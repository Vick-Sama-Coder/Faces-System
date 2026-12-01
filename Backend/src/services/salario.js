import db from '../db/client.js';
import Salario from '../repository/salario.js';
import AuditoriaService from './auditoria.js';
import { criarErro } from '../utils/erro.js';
import { sql } from 'drizzle-orm';

//derivar o intervalo aqui evita que cada cliente envie datas de inicio/fim inconsistentes
function periodoMensal(periodo) {
    const match = /^(\d{4})-(\d{2})$/.exec(periodo || "");

    if (!match) {
        throw criarErro(400, "O periodo deve estar no formato AAAA-MM");
    }

    const mes = Number(match[2]);
    if (mes < 1 || mes > 12) {
        throw criarErro(400, "Mes invalido");
    }

    const ultimoDia = new Date(Number(match[1]), mes, 0).getDate();
    return {
        inicio: `${match[1]}-${match[2]}-01`,
        fim: `${match[1]}-${match[2]}-${String(ultimoDia).padStart(2, "0")}`,
        diasNoMes: ultimoDia
    };
}

//O salao trabalha no fuso de Mocambique. Usar a data local evita que o corte
//do mes mude por causa do fuso do servidor (por exemplo, perto da meia-noite).
const FUSO_HORARIO = 'Africa/Maputo';

function dataHoje() {
    return new Intl.DateTimeFormat('en-CA', {
        timeZone: FUSO_HORARIO,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    }).format(new Date());
}

function adicionarDias(dataIso, quantidade) {
    const [ano, mes, dia] = dataIso.split('-').map(Number);
    const data = new Date(Date.UTC(ano, mes - 1, dia + quantidade));
    return data.toISOString().slice(0, 10);
}

function diferencaEmDias(de, ate) {
    const [anoDe, mesDe, diaDe] = de.split('-').map(Number);
    const [anoAte, mesAte, diaAte] = ate.split('-').map(Number);
    return Math.round(
        (Date.UTC(anoAte, mesAte - 1, diaAte) - Date.UTC(anoDe, mesDe - 1, diaDe)) / 86400000
    );
}

//Dias que ja podem entrar no calculo: os dias anteriores contam sempre; o dia
//de hoje so conta depois de estar fechado (saida registada ou falta marcada).
//Para meses passados isto corresponde ao mes inteiro; para meses futuros, zero.
export function diasConsideradosNoPeriodo(periodo, hoje = dataHoje()) {
    const { inicio, fim, diasNoMes } = periodoMensal(periodo);
    const ontem = adicionarDias(hoje, -1);
    const limite = ontem < inicio ? null : (ontem > fim ? fim : ontem);
    const diasAteOntem = limite ? diferencaEmDias(inicio, limite) + 1 : 0;

    return {
        inicio,
        fim,
        diasNoMes,
        hoje,
        ontem,
        diasAteOntem,
        hojeNoPeriodo: hoje >= inicio && hoje <= fim
    };
}

//so funcionarios ativos entram: um administrador sem vinculo nao recebe salario nem comissao (RF17)
const processar = async (periodo, registado_por) => {
    const { inicio, fim } = periodoMensal(periodo);

    return db.transaction(async (tx) => {
        const funcionarios = await Salario.findFuncionariosAtivos(tx);
        const reducoes = await computarReducoesAssiduidade(periodo, tx);
        const reducoesPorFuncionario = new Map(reducoes.map((r) => [r.funcionario_id, r]));
        const criados = [];

        for (const funcionario of funcionarios) {
            const comissoes = await Salario.somaComissoes(tx, funcionario.id, inicio, fim);
            const base = funcionario.salario;
            const reducao = reducoesPorFuncionario.get(funcionario.id);
            const totalHorasExtras = Math.round(reducao?.horasExtrasMin || 0);
            const valorHorasExtras = reducao?.valorHorasExtras || 0;
            const totalHorasEmFalta = Math.round(reducao?.horasEmFaltaMin || 0);
            const valorDeducaoAssiduidade = reducao?.valor || 0;
            const totalAPagar = base + comissoes + valorHorasExtras - valorDeducaoAssiduidade;

            const id = await Salario.inserirProcessamento(tx, {
                funcionario_id: funcionario.id,
                periodo_inicio: inicio,
                periodo_fim: fim,
                salario_base: base,
                total_comissoes: comissoes,
                total_horas_extras: totalHorasExtras,
                valor_horas_extras: valorHorasExtras,
                total_horas_em_falta: totalHorasEmFalta,
                valor_deducao_assiduidade: valorDeducaoAssiduidade,
                total_deducoes: valorDeducaoAssiduidade,
                total_a_pagar: totalAPagar
            });

            if (id) {
                criados.push(id);
                await AuditoriaService.registar({
                    id_utilizador: registado_por,
                    entidade: "processamento_salarial",
                    id_registo: id,
                    operacao: "criar",
                    depois: {
                        funcionario_id: funcionario.id,
                        periodo_inicio: inicio,
                        periodo_fim: fim,
                        salario_base: base,
                        total_comissoes: comissoes,
                        total_horas_extras: totalHorasExtras,
                        valor_horas_extras: valorHorasExtras,
                        total_horas_em_falta: totalHorasEmFalta,
                        valor_deducao_assiduidade: valorDeducaoAssiduidade,
                        total_deducoes: valorDeducaoAssiduidade,
                        total_a_pagar: totalAPagar
                    }
                }, tx);
            }
        }

        const processamentos = await Salario.findProcessamentos({ periodo }, tx);
        await aplicarReducoesNosProcessamentos(
            tx,
            periodo,
            registado_por,
            processamentos,
            reducoes
        );

        return criados;
    });
};

//so em Preparado: depois de aprovado o salario deixa de poder mudar (RF19)
const atualizarDeducoes = async (processamento_id, deducoes, registado_por) => {
    const processamento = await Salario.findProcessamentoById(processamento_id);

    if (!processamento) {
        throw criarErro(404, "Processamento nao encontrado");
    }
    if (processamento.estado !== "Preparado") {
        throw criarErro(409, "So processamentos em Preparado podem ser alterados");
    }

    await db.transaction(async (tx) => {
        await Salario.substituirDeducoes(tx, processamento_id, deducoes, registado_por);
        await Salario.recalcular(tx, processamento_id);

        await AuditoriaService.registar({
            id_utilizador: registado_por,
            entidade: "processamento_salarial",
            id_registo: processamento_id,
            operacao: "atualizar_deducoes",
            depois: { deducoes: deducoes.length, total: deducoes.reduce((s, d) => s + Number(d.valor), 0) }
        }, tx);
    });

    return Salario.findProcessamentoById(processamento_id);
};

//Preparado -> Aprovado (RF19; requer salarios:aprovar)
const aprovar = async (processamento_id, aprovado_por) => {
    const processamento = await Salario.findProcessamentoById(processamento_id);

    if (!processamento) {
        throw criarErro(404, "Processamento nao encontrado");
    }
    if (processamento.estado !== "Preparado") {
        throw criarErro(409, "So processamentos em Preparado podem ser aprovados");
    }

    await db.transaction(async (tx) => {
        await Salario.aprovar(processamento_id, aprovado_por, tx);

        await AuditoriaService.registar({
            id_utilizador: aprovado_por,
            entidade: "processamento_salarial",
            id_registo: processamento_id,
            operacao: "aprovar",
            antes: { estado: processamento.estado },
            depois: { estado: "Aprovado" }
        }, tx);
    });

    return Salario.findProcessamentoById(processamento_id);
};

//ao pagar, as comissoes do periodo passam a pagas para nao voltarem a ser contadas
const pagar = async (processamento_id, registado_por) => {
    const processamento = await Salario.findProcessamentoById(processamento_id);

    if (!processamento) {
        throw criarErro(404, "Processamento nao encontrado");
    }
    if (processamento.estado !== "Aprovado") {
        throw criarErro(409, "So processamentos aprovados podem ser pagos");
    }

    await db.transaction(async (tx) => {
        await Salario.pagar(processamento_id, tx);
        await Salario.marcarComissoesPagas(
            tx,
            processamento.funcionario_id,
            processamento.periodo_inicio,
            processamento.periodo_fim
        );

        await AuditoriaService.registar({
            id_utilizador: registado_por,
            entidade: "processamento_salarial",
            id_registo: processamento_id,
            operacao: "pagar",
            antes: { estado: processamento.estado },
            depois: { estado: "Pago", total_a_pagar: processamento.total_a_pagar }
        }, tx);
    });

    return Salario.findProcessamentoById(processamento_id);
};


//O salario base cobre 10 horas por cada dia do mes. As horas em falta e extras
//sao acumuladas ate ao corte (dias anteriores + hoje, se fechado) e valorizadas
//ao valor da hora do mes completo. As ausencias parciais do dia sao subtraidas
//as horas entre entrada e saida.
export const MINUTOS_PREVISTAS_DIA = 10 * 60;
export const TIPO_DEDUCAO_ASSIDUIDADE = 'reducao_assiduidade';
// As horas acima da meta sao pagas ao valor da hora normal. Se a regra da
// empresa mudar (por exemplo, 1.5x), basta alterar este fator.
export const FATOR_HORAS_EXTRAS = 1;

//Calcula, para cada funcionario ativo, a efetividade e o saldo de horas ate ao
//corte, sem gravar nada. Devolve todos os funcionarios (mesmo com saldo 0)
//para o relatorio poder mostrar a efetividade; quem aplica decide o que fazer
//com valor 0.
export const computarReducoesAssiduidade = async (periodo, executor = db, limites = {}) => {
    const {
        inicio: inicioMes,
        fim: fimMes,
        diasNoMes,
        hoje
    } = diasConsideradosNoPeriodo(periodo);

    // O relatorio pode pedir apenas uma parte do mes. O calculo restringe-se a
    // essa janela, mas o valor da hora continua a usar as horas do mes completo.
    const inicio = limites.de && limites.de > inicioMes ? limites.de : inicioMes;
    const fimLimite = limites.ate && limites.ate < fimMes ? limites.ate : fimMes;
    const ontem = adicionarDias(hoje, -1);
    const limiteAteOntem = ontem < inicio ? null : (ontem > fimLimite ? fimLimite : ontem);
    const diasAteOntem = limiteAteOntem ? diferencaEmDias(inicio, limiteAteOntem) + 1 : 0;
    const hojeNoPeriodo = hoje >= inicio && hoje <= fimLimite;
    const previstasMesMin = diasNoMes * MINUTOS_PREVISTAS_DIA;
    // Hoje so entra na soma das horas trabalhadas depois de fechado; por isso
    // a consulta vai ate hoje (para saber se fechou) mas o total e separado.
    const limiteConsulta = hoje < fimLimite ? hoje : fimLimite;
    const resultado = await executor.execute(sql`
        with registos as (
            select
                a.id,
                a.funcionario_id,
                a.data,
                (
                    a.tipo_ocorrencia in (
                        'falta_justificada',
                        'falta_injustificada',
                        'ausencia'
                    )
                    or (
                        (
                            a.tipo_ocorrencia is null
                            or a.tipo_ocorrencia not in (
                                'falta_justificada',
                                'falta_injustificada',
                                'ausencia',
                                'sem_registo'
                            )
                        )
                        and a.hora_entrada_real is not null
                        and a.hora_saida_real is not null
                        and a.hora_saida_real > a.hora_entrada_real
                    )
                ) as fechado,
                case
                    when (
                        (
                            a.tipo_ocorrencia is null
                            or a.tipo_ocorrencia not in (
                                'falta_justificada',
                                'falta_injustificada',
                                'ausencia',
                                'sem_registo'
                            )
                        )
                        and a.hora_entrada_real is not null
                        and a.hora_saida_real is not null
                        and a.hora_saida_real > a.hora_entrada_real
                    )
                    then greatest(0, (
                        extract(epoch from a.hora_saida_real)
                        - extract(epoch from a.hora_entrada_real)
                        - coalesce((
                            select sum(
                                extract(epoch from aa.hora_fim)
                                - extract(epoch from aa.hora_inicio)
                            )
                              from assiduidade_ausencia aa
                             where aa.assiduidade_id = a.id
                        ), 0)
                    ))::int
                    else 0
                end as trabalhadas_segundos
              from assiduidade a
             where a.data >= ${inicio}
               and a.data <= ${limiteConsulta}
        )
        select
            f.id as funcionario_id,
            f.nome as funcionario_nome,
            f.salario as salario_base,
            coalesce(sum(
                case when r.data < ${hoje} then r.trabalhadas_segundos else 0 end
            ), 0)::int as trabalhadas_ate_ontem_segundos,
            coalesce(sum(
                case when r.data = ${hoje} then r.trabalhadas_segundos else 0 end
            ), 0)::int as trabalhadas_hoje_segundos,
            count(r.id) filter (where r.data < ${hoje})::int as dias_com_registo_ate_ontem,
            count(r.id) filter (where r.data = ${hoje})::int as registos_hoje,
            coalesce(bool_or(r.data = ${hoje} and r.fechado), false) as hoje_fechado,
            exists (
                select 1
                  from processamento_salarial p
                 where p.funcionario_id = f.id
                   and to_char(p.periodo_inicio, 'YYYY-MM') = ${periodo}
            ) as tem_processamento
        from funcionario f
        left join registos r on r.funcionario_id = f.id
        where f.estado = 'Ativo'
        group by f.id, f.nome, f.salario
        order by f.nome
    `);

    return resultado.rows.map((linha) => {
        const incluiHoje = hojeNoPeriodo && Boolean(linha.hoje_fechado);
        const diasConsiderados = diasAteOntem + (incluiHoje ? 1 : 0);
        const trabalhadasMin = (
            Number(linha.trabalhadas_ate_ontem_segundos)
            + (incluiHoje ? Number(linha.trabalhadas_hoje_segundos) : 0)
        ) / 60;
        const diasComRegisto = (
            Number(linha.dias_com_registo_ate_ontem)
            + (incluiHoje ? Number(linha.registos_hoje) : 0)
        );
        const previstasMin = diasConsiderados * MINUTOS_PREVISTAS_DIA;
        const horasEmFaltaMin = Math.max(0, previstasMin - trabalhadasMin);
        const horasExtrasMin = Math.max(0, trabalhadasMin - previstasMin);
        const salarioBase = Number(linha.salario_base);
        const efetividade = previstasMin > 0 ? (trabalhadasMin / previstasMin) * 100 : 0;
        // O valor da hora e sempre o do mes completo (salario mensal / horas
        // mensais), para que uma falta de 1h desconte exatamente 1h de salario.
        const valor = Math.round(salarioBase * horasEmFaltaMin / previstasMesMin);
        const valorHorasExtras = Math.round(
            (salarioBase * horasExtrasMin / previstasMesMin) * FATOR_HORAS_EXTRAS
        );
        const reducaoPercentual = salarioBase > 0 ? (valor / salarioBase) * 100 : 0;
        const semRegistos = diasComRegisto === 0;
        return {
            funcionario_id: Number(linha.funcionario_id),
            funcionario_nome: linha.funcionario_nome,
            salario_base: salarioBase,
            trabalhadas: trabalhadasMin,
            previstas: previstasMin,
            previstasMes: previstasMesMin,
            diasConsiderados,
            diasComRegisto,
            dataReferencia: limiteConsulta,
            incluiHoje,
            horasEmFalta: horasEmFaltaMin / 60,
            horasEmFaltaMin,
            horasExtras: horasExtrasMin / 60,
            horasExtrasMin,
            valor,
            valorDeducaoAssiduidade: valor,
            valorHorasExtras,
            efetividade,
            reducaoPercentual,
            semRegistos,
            temProcessamento: Boolean(linha.tem_processamento),
            tipo: TIPO_DEDUCAO_ASSIDUIDADE,
            descricao: `Desconto proporcional por assiduidade (${(horasEmFaltaMin / 60).toFixed(1)} horas em falta até ${limiteConsulta})`
        };
    });
};

async function aplicarReducoesNosProcessamentos(tx, periodo, registado_por, processamentos, reducoes) {
    const reducoesPorFuncionario = new Map(reducoes.map((r) => [r.funcionario_id, r]));
    const atualizacoes = [];
    const ignorados = [];
    const aplicadas = [];

    for (const processamento of processamentos) {
        if (processamento.estado !== 'Preparado') {
            ignorados.push({ processamento_id: processamento.id, estado: processamento.estado });
            continue;
        }

        const reducao = reducoesPorFuncionario.get(processamento.funcionario_id);
        if (!reducao) continue;

        const totalHorasEmFalta = Math.round(reducao.horasEmFaltaMin || 0);
        const valorDeducaoAssiduidade = reducao.valor || 0;
        const totalHorasExtras = Math.round(reducao.horasExtrasMin || 0);
        const valorHorasExtras = reducao.valorHorasExtras || 0;

        await Salario.atualizarAssiduidade(tx, processamento.id, {
            total_horas_em_falta: totalHorasEmFalta,
            valor_deducao_assiduidade: valorDeducaoAssiduidade,
            total_horas_extras: totalHorasExtras,
            valor_horas_extras: valorHorasExtras
        });
        await Salario.removerDeducoesPorTipo(tx, processamento.id, TIPO_DEDUCAO_ASSIDUIDADE);

        if (valorDeducaoAssiduidade > 0) {
            await Salario.inserirDeducao(tx, {
                processamento_id: processamento.id,
                tipo: TIPO_DEDUCAO_ASSIDUIDADE,
                descricao: reducao.descricao,
                valor: valorDeducaoAssiduidade,
                motivo: `Assiduidade: ${reducao.horasEmFalta.toFixed(1)} horas em falta (${reducao.reducaoPercentual.toFixed(1)}% do salario base)`,
                aprovado_por: registado_por
            });
        }

        if (totalHorasEmFalta > 0 || totalHorasExtras > 0) {
            aplicadas.push({
                funcionario_id: reducao.funcionario_id,
                efetividade: reducao.efetividade,
                reducaoPercentual: reducao.reducaoPercentual,
                horasEmFalta: reducao.horasEmFalta,
                valor: valorDeducaoAssiduidade,
                horasExtras: reducao.horasExtras,
                valorHorasExtras
            });
        }

        await Salario.recalcular(tx, processamento.id);
        atualizacoes.push(await Salario.findProcessamentoById(processamento.id, tx));
    }

    await AuditoriaService.registar({
        id_utilizador: registado_por,
        entidade: 'processamento_salarial',
        id_registo: null,
        operacao: 'reducao_assiduidade',
        antes: null,
        depois: { periodo, reducoes: aplicadas }
    }, tx);

    return { atualizacoes, ignorados, aplicadas };
}

//Calcula e aplica a assiduidade aos processamentos do periodo: desconto pelas
//horas em falta e pagamento das horas acima da meta mensal. A reducao e guardada
//como deducaoSalarial (tipo 'reducao_assiduidade'); antes de gravar remove a
//reducao anterior do mesmo tipo, para o calculo poder ser repetido sem duplicar
//o desconto. As deducoes manuais existentes nao sao tocadas e apenas
//processamentos em Preparado sao alterados (os aprovados/pagos ficam fechados).
export const aplicarReducoesAssiduidade = async (periodo, registado_por, executor = null) => {
    const aplicar = async (tx) => {
        const reducoes = await computarReducoesAssiduidade(periodo, tx);
        const processamentos = await Salario.findProcessamentos({ periodo }, tx);
        const comProcessamento = new Set(processamentos.map((p) => p.funcionario_id));
        const semProcessamento = reducoes.filter(
            (r) => (r.horasEmFaltaMin > 0 || r.horasExtrasMin > 0) && !comProcessamento.has(r.funcionario_id)
        ).length;
        const resultado = await aplicarReducoesNosProcessamentos(
            tx,
            periodo,
            registado_por,
            processamentos,
            reducoes
        );

        return { ...resultado, semProcessamento };
    };

    return executor ? aplicar(executor) : db.transaction(aplicar);
};

const SalarioService = {
    processar,
    atualizarDeducoes,
    aprovar,
    pagar,
    computarReducoesAssiduidade,
    aplicarReducoesAssiduidade
};

export default SalarioService;
