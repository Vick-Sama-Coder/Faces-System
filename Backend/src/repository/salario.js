import { and, asc, eq, ne, sql } from 'drizzle-orm';
import db from '../db/client.js';
import {
    atendimento,
    atendimentoServico,
    comissao,
    deducaoSalarial,
    funcionario,
    processamentoSalarial
} from '../db/schema/index.js';

const campos = {
    id: processamentoSalarial.id,
    funcionario_id: processamentoSalarial.funcionario_id,
    funcionario_nome: funcionario.nome,
    periodo_inicio: processamentoSalarial.periodo_inicio,
    periodo_fim: processamentoSalarial.periodo_fim,
    salario_base: processamentoSalarial.salario_base,
    total_comissoes: processamentoSalarial.total_comissoes,
    total_horas_extras: processamentoSalarial.total_horas_extras,
    valor_horas_extras: processamentoSalarial.valor_horas_extras,
    total_horas_em_falta: processamentoSalarial.total_horas_em_falta,
    valor_deducao_assiduidade: processamentoSalarial.valor_deducao_assiduidade,
    total_deducoes: processamentoSalarial.total_deducoes,
    total_a_pagar: processamentoSalarial.total_a_pagar,
    estado: processamentoSalarial.estado,
    aprovado_por: processamentoSalarial.aprovado_por,
    data_aprovacao: processamentoSalarial.data_aprovacao,
    data_pagamento: processamentoSalarial.data_pagamento,
    criado_em: processamentoSalarial.criado_em
};

//filtros opcionais porque o processamento e procurado por mes, funcionario ou estado
const findProcessamentos = async ({ periodo, funcionario: funcionarioId, estado } = {}, executor = db) => {
    const condicoes = [];

    if (periodo !== undefined && periodo !== null && periodo !== '') {
        condicoes.push(sql`to_char(${processamentoSalarial.periodo_inicio}, 'YYYY-MM') = ${periodo}`);
    }
    if (funcionarioId !== undefined && funcionarioId !== null && funcionarioId !== '') {
        condicoes.push(eq(processamentoSalarial.funcionario_id, funcionarioId));
    }
    if (estado !== undefined && estado !== null && estado !== '') {
        condicoes.push(eq(processamentoSalarial.estado, estado));
    }

    return executor.select(campos)
        .from(processamentoSalarial)
        .innerJoin(funcionario, eq(funcionario.id, processamentoSalarial.funcionario_id))
        .where(condicoes.length > 0 ? and(...condicoes) : undefined)
        .orderBy(sql`${processamentoSalarial.periodo_inicio} desc`, asc(funcionario.nome));
};

const findProcessamentoById = async (id, executor = db) => {
    const [linha] = await executor.select(campos)
        .from(processamentoSalarial)
        .innerJoin(funcionario, eq(funcionario.id, processamentoSalarial.funcionario_id))
        .where(eq(processamentoSalarial.id, id))
        .limit(1);

    return linha || null;
};

const findDeducoes = async (processamento_id) => {
    return db.select({
        id: deducaoSalarial.id,
        processamento_id: deducaoSalarial.processamento_id,
        tipo: deducaoSalarial.tipo,
        descricao: deducaoSalarial.descricao,
        valor: deducaoSalarial.valor,
        motivo: deducaoSalarial.motivo,
        aprovado_por: deducaoSalarial.aprovado_por,
        criado_em: deducaoSalarial.criado_em
    })
        .from(deducaoSalarial)
        .where(eq(deducaoSalarial.processamento_id, processamento_id))
        .orderBy(asc(deducaoSalarial.id));
};

//---- recebem o executor para participarem na transacao do servico ----

const findFuncionariosAtivos = async (executor) => {
    return executor.select({
        id: funcionario.id,
        nome: funcionario.nome,
        salario: funcionario.salario
    })
        .from(funcionario)
        .where(eq(funcionario.estado, 'Ativo'))
        .orderBy(asc(funcionario.nome));
};

//excluir as ja pagas evita que a mesma comissao entre em dois processamentos (RN05).
//Comissoes de atendimentos anulados nunca entram na folha: as ja pagas ficam no
//historico salarial e as Elegivel sao invalidas.
const somaComissoes = async (executor, funcionario_id, periodo_inicio, periodo_fim) => {
    const [linha] = await executor.select({
        total: sql`coalesce(sum(${comissao.valor_comissao}), 0)::int`
    })
        .from(comissao)
        .innerJoin(atendimentoServico, eq(atendimentoServico.id, comissao.atendimento_servico_id))
        .innerJoin(atendimento, eq(atendimento.id, atendimentoServico.atendimento_id))
        .where(and(
            eq(comissao.funcionario_id, funcionario_id),
            eq(comissao.estado, 'Elegivel'),
            ne(atendimento.estado, 'Anulado'),
            sql`${comissao.criado_em}::date between ${periodo_inicio} and ${periodo_fim}`
        ));

    return linha.total;
};

//ignorar o conflito torna o processamento repetivel sem duplicar o mesmo periodo (indice unico)
const inserirProcessamento = async (tx, {
    funcionario_id,
    periodo_inicio,
    periodo_fim,
    salario_base,
    total_comissoes,
    total_horas_extras,
    valor_horas_extras,
    total_horas_em_falta,
    valor_deducao_assiduidade,
    total_deducoes,
    total_a_pagar
}) => {
    const [linha] = await tx.insert(processamentoSalarial)
        .values({
            funcionario_id,
            periodo_inicio,
            periodo_fim,
            salario_base,
            total_comissoes,
            total_horas_extras,
            valor_horas_extras,
            total_horas_em_falta,
            valor_deducao_assiduidade,
            total_deducoes,
            total_a_pagar
        })
        .onConflictDoNothing()
        .returning({ id: processamentoSalarial.id });

    return linha?.id || null;
};

const substituirDeducoes = async (tx, processamento_id, deducoes, aprovado_por) => {
    await tx.delete(deducaoSalarial)
        .where(and(
            eq(deducaoSalarial.processamento_id, processamento_id),
            ne(deducaoSalarial.tipo, 'reducao_assiduidade')
        ));

    if (deducoes.length === 0) {
        return;
    }

    await tx.insert(deducaoSalarial).values(
        deducoes.map((deducao) => ({
            processamento_id,
            tipo: deducao.tipo,
            descricao: deducao.descricao ?? null,
            valor: deducao.valor,
            motivo: deducao.motivo ?? null,
            aprovado_por
        }))
    );
};

//remover as deducoes de um tipo antes de as recalcular (mantem o calculo repetivel)
const removerDeducoesPorTipo = async (tx, processamento_id, tipo) => {
    await tx.delete(deducaoSalarial)
        .where(and(
            eq(deducaoSalarial.processamento_id, processamento_id),
            eq(deducaoSalarial.tipo, tipo)
        ));
};

//as horas em falta e as horas extras sao recalculadas a partir da assiduidade
const atualizarAssiduidade = async (tx, processamento_id, {
    total_horas_em_falta,
    valor_deducao_assiduidade,
    total_horas_extras,
    valor_horas_extras
}) => {
    const [linha] = await tx.update(processamentoSalarial)
        .set({
            total_horas_em_falta,
            valor_deducao_assiduidade,
            total_horas_extras,
            valor_horas_extras
        })
        .where(eq(processamentoSalarial.id, processamento_id))
        .returning({ id: processamentoSalarial.id });

    return linha || null;
};

//Depois de uma comissao ou do salario base mudar, os processamentos ainda em
//Preparado tem de acompanhar. So estes podem mudar; aprovados/pagos ficam
//fechados. O total usa as comissoes Elegivel do periodo, tal como o
//processamento inicial, e o salario base atual do funcionario.
const recalcularProcessamentosPreparados = async (executor) => {
    await executor.execute(sql`
        update processamento_salarial p
           set salario_base = f.salario,
               total_comissoes = t.total_comissoes,
               total_a_pagar = f.salario + t.total_comissoes
                             + p.valor_horas_extras - p.total_deducoes
          from (
              select p2.id,
                     coalesce(sum(c.valor_comissao), 0)::int as total_comissoes
                from processamento_salarial p2
                left join comissao c
                  on c.funcionario_id = p2.funcionario_id
                 and c.estado = 'Elegivel'
                 and c.criado_em::date between p2.periodo_inicio and p2.periodo_fim
                left join atendimento_servico s on s.id = c.atendimento_servico_id
                left join atendimento a on a.id = s.atendimento_id
               where p2.estado = 'Preparado'
                 and (c.id is null or a.estado <> 'Anulado')
               group by p2.id
          ) t,
          funcionario f
         where p.id = t.id
           and f.id = p.funcionario_id
    `);
};

//recalcular a partir das linhas evita guardar totais que divergem das deducoes
const recalcular = async (tx, processamento_id) => {
    await tx.execute(sql`
        update processamento_salarial p
           set total_deducoes = coalesce(t.total, 0),
               total_a_pagar = p.salario_base + p.total_comissoes + p.valor_horas_extras - coalesce(t.total, 0)
          from (select ${processamento_id}::int as id) x
          left join (
               select processamento_id, sum(valor)::int as total
                 from deducao_salarial
                where processamento_id = ${processamento_id}
                group by processamento_id
          ) t on t.processamento_id = x.id
         where p.id = x.id
    `);
};


//inserir uma deducao salarial a um processamento
const inserirDeducao = async (tx, {
    processamento_id,
    tipo,
    descricao,
    valor,
    motivo,
    aprovado_por
}) => {
    const [linha] = await tx.insert(deducaoSalarial)
        .values({
            processamento_id,
            tipo,
            descricao: descricao ?? null,
            valor,
            motivo: motivo ?? null,
            aprovado_por
        })
        .returning({ id: deducaoSalarial.id });
    return linha?.id || null;
};

//---- mudancas de estado simples, fora de transacao (db) ----

const aprovar = async (id, aprovado_por, executor = db) => {
    const [linha] = await executor.update(processamentoSalarial)
        .set({
            estado: 'Aprovado',
            aprovado_por,
            data_aprovacao: sql`now()`
        })
        .where(eq(processamentoSalarial.id, id))
        .returning({ id: processamentoSalarial.id });

    return linha || null;
};

const pagar = async (id, executor = db) => {
    const [linha] = await executor.update(processamentoSalarial)
        .set({
            estado: 'Pago',
            data_pagamento: sql`now()`
        })
        .where(eq(processamentoSalarial.id, id))
        .returning({ id: processamentoSalarial.id });

    return linha || null;
};

//marcar como pagas ao liquidar o salario impede que voltem a entrar num proximo processamento.
//Atendimentos anulados ficam de fora para uma comissao invalida nao passar a historica.
const marcarComissoesPagas = async (executor, funcionario_id, periodo_inicio, periodo_fim) => {
    await executor.execute(sql`
        update comissao c
           set estado = 'Paga'
          from atendimento_servico s
          join atendimento a on a.id = s.atendimento_id
         where c.atendimento_servico_id = s.id
           and a.estado <> 'Anulado'
           and c.funcionario_id = ${funcionario_id}
           and c.estado = 'Elegivel'
           and c.criado_em::date between ${periodo_inicio} and ${periodo_fim}
    `);
};

const Salario = {
    findProcessamentos,
    findProcessamentoById,
    findDeducoes,
    findFuncionariosAtivos,
    somaComissoes,
    inserirProcessamento,
    substituirDeducoes,
    atualizarAssiduidade,
    recalcular,
    recalcularProcessamentosPreparados,
    inserirDeducao,
    removerDeducoesPorTipo,
    aprovar,
    pagar,
    marcarComissoesPagas
};

export default Salario;
