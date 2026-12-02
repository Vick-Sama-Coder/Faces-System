import { and, eq, sql } from 'drizzle-orm';
import db from '../db/client.js';
import { comissao, funcionario } from '../db/schema/index.js';

const campos = {
    id: comissao.id,
    atendimento_servico_id: comissao.atendimento_servico_id,
    funcionario_id: comissao.funcionario_id,
    funcionario_nome: funcionario.nome,
    taxa: sql`${comissao.taxa}::float8`,
    base_calculo: comissao.base_calculo,
    valor_comissao: comissao.valor_comissao,
    estado: comissao.estado,
    criado_em: comissao.criado_em
};

//listagem com filtros opcionais (funcionario, periodo, estado)
const findAll = async ({ funcionario: funcionarioId, de, ate, estado } = {}) => {
    const condicoes = [];

    if (funcionarioId !== undefined && funcionarioId !== null && funcionarioId !== '') {
        condicoes.push(eq(comissao.funcionario_id, funcionarioId));
    }
    if (de) condicoes.push(sql`${comissao.criado_em}::date >= ${de}`);
    if (ate) condicoes.push(sql`${comissao.criado_em}::date <= ${ate}`);
    if (estado !== undefined && estado !== null && estado !== '') {
        condicoes.push(eq(comissao.estado, estado));
    }

    return db.select(campos)
        .from(comissao)
        .innerJoin(funcionario, eq(funcionario.id, comissao.funcionario_id))
        .where(condicoes.length > 0 ? and(...condicoes) : undefined)
        .orderBy(sql`${comissao.criado_em} desc`);
};

//gera a comissao de cada servico do atendimento que ainda nao tenha comissao.
//a taxa especifica por servico sobrepoe-se a geral do funcionario (RN27);
//o "on conflict do nothing" garante idempotencia (no maximo uma por servico).
//Nos servicos consumidos de um agendamento pre-pago a linha do atendimento tem
//valor zero (a receita foi reconhecida no pagamento); a base da comissao e o
//preco unitario acordado no agendamento.
//
//A comissao pertence ao mes do servico, nao ao dia em que a linha foi gerada.
//Assim a receita e a comissao do mesmo atendimento aparecem sempre no mesmo
//periodo, mesmo que o pagamento ou uma correcao aconteca meses depois.
const gerarParaAtendimento = async (
    tx,
    atendimento_id,
    { apenasAgendamento = false, atualizar = false } = {}
) => {
    const filtroAgendamento = apenasAgendamento
        ? sql`and s.agendamento_servico_id is not null`
        : sql``;
    // Numa edicao o valor/taxa/funcionario/data podem mudar. Atualizar a linha
    // existente acompanha a data do servico; comissoes ja pagas ficam intactas
    // porque sao historico de folha.
    const conflito = atualizar
        ? sql`do update set
                  funcionario_id = excluded.funcionario_id,
                  taxa = excluded.taxa,
                  base_calculo = excluded.base_calculo,
                  valor_comissao = excluded.valor_comissao,
                  criado_em = excluded.criado_em
                where comissao.estado <> 'Paga'`
        : sql`do nothing`;

    await tx.execute(sql`
        insert into comissao (atendimento_servico_id, funcionario_id, taxa, base_calculo, valor_comissao, criado_em)
        select s.id,
               s.funcionario_id,
               coalesce(cc.taxa_percentual, f.comissao_percentual),
               coalesce(ags.preco_unitario, s.valor_final),
               round(coalesce(ags.preco_unitario, s.valor_final) * coalesce(cc.taxa_percentual, f.comissao_percentual) / 100)::int,
               a.data_hora
          from atendimento_servico s
          join atendimento a on a.id = s.atendimento_id
          join funcionario f on f.id = s.funcionario_id
          left join agendamento_servico ags on ags.id = s.agendamento_servico_id
          left join lateral (
               select c.taxa_percentual
                 from comissao_config c
                where c.funcionario_id = s.funcionario_id
                  and c.servico_id = s.servico_id
                  and c.estado = 'Ativo'
                order by c.vigencia_inicio desc
                limit 1
          ) cc on true
         where s.atendimento_id = ${atendimento_id}
           and s.estado = 'Ativo'
           ${filtroAgendamento}
        on conflict (atendimento_servico_id) ${conflito}
    `);
};

// As comissoes ainda por pagar sao derivadas das linhas ativas. As que ja
// foram pagas ficam intactas: sao historico de folha e nao devem ser apagadas
// por uma edicao posterior do atendimento.
const deleteParaAtendimento = async (executor, atendimento_id) => {
    await executor.execute(sql`
        delete from comissao
         where estado <> 'Paga'
           and atendimento_servico_id in (
               select id
                 from atendimento_servico
                where atendimento_id = ${atendimento_id}
           )
    `);
};

// Remove comissoes nao pagas de linhas que deixaram de ser elegiveis (linha
// anulada ou servico normal num atendimento que voltou a ter saldo em falta).
const removerInvalidasParaAtendimento = async (executor, atendimento_id, { completo }) => {
    const condicaoElegivel = completo
        ? sql`s.estado = 'Ativo'`
        : sql`s.estado = 'Ativo' and s.agendamento_servico_id is not null`;

    await executor.execute(sql`
        delete from comissao c
         using atendimento_servico s
         where c.atendimento_servico_id = s.id
           and s.atendimento_id = ${atendimento_id}
           and c.estado <> 'Paga'
           and not (${condicaoElegivel})
    `);
};

// Sincroniza as comissoes de um atendimento mantendo as linhas existentes.
// `completo` indica se todas as linhas ativas ja foram liquidadas; quando
// falso, so as linhas pre-pagas continuam a gerar comissao.
const sincronizarParaAtendimento = async (tx, atendimento_id, { completo = false } = {}) => {
    const resultado = await tx.execute(sql`
        select estado from atendimento where id = ${atendimento_id}
    `);
    const estado = resultado.rows[0]?.estado;

    if (!estado || estado === 'Anulado') {
        await deleteParaAtendimento(tx, atendimento_id);
        return;
    }

    await gerarParaAtendimento(tx, atendimento_id, {
        apenasAgendamento: !completo,
        atualizar: true
    });
    await removerInvalidasParaAtendimento(tx, atendimento_id, { completo });
};

const Comissao = {
    findAll,
    gerarParaAtendimento,
    deleteParaAtendimento,
    sincronizarParaAtendimento
};

export default Comissao;
