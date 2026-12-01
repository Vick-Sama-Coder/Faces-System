import assert from "node:assert/strict";
import test from "node:test";
import { PgDialect } from "drizzle-orm/pg-core";
import {
    computarReducoesAssiduidade,
    diasConsideradosNoPeriodo,
    MINUTOS_PREVISTAS_DIA,
    TIPO_DEDUCAO_ASSIDUIDADE
} from "../src/services/salario.js";

function criarExecutor(rows) {
    let query;

    return {
        async execute(sql) {
            query = new PgDialect().sqlToQuery(sql);
            return { rows };
        },
        getQuery() {
            return query;
        }
    };
}

function linha(funcionario_id, trabalhadasMin, salario_base = 100_000, diasComRegisto = 31) {
    return {
        funcionario_id,
        funcionario_nome: `Funcionário ${funcionario_id}`,
        salario_base,
        trabalhadas_ate_ontem_segundos: trabalhadasMin * 60,
        trabalhadas_hoje_segundos: 0,
        dias_com_registo_ate_ontem: diasComRegisto,
        registos_hoje: 0,
        hoje_fechado: false,
        tem_processamento: true
    };
}

test("desconta proporcionalmente as horas mensais em falta e limita o desconto ao salário base", async () => {
    const executor = criarExecutor([
        linha(1, 300 * 60, 5_000),
        linha(2, 320 * 60, 5_000)
    ]);

    const reducoes = await computarReducoesAssiduidade("2026-10", executor);

    assert.deepEqual(
        reducoes.map(({
            trabalhadas,
            previstas,
            horasEmFalta,
            horasExtras,
            valorHorasExtras,
            efetividade,
            reducaoPercentual,
            valor,
            tipo
        }) => ({
            trabalhadas,
            previstas,
            horasEmFalta,
            horasExtras,
            valorHorasExtras,
            efetividade,
            reducaoPercentual,
            valor,
            tipo
        })),
        [
            {
                trabalhadas: 18_000,
                previstas: 31 * MINUTOS_PREVISTAS_DIA,
                horasEmFalta: 10,
                horasExtras: 0,
                valorHorasExtras: 0,
                efetividade: (300 / 310) * 100,
                reducaoPercentual: (161 / 5_000) * 100,
                valor: 161,
                tipo: TIPO_DEDUCAO_ASSIDUIDADE
            },
            {
                trabalhadas: 19_200,
                previstas: 31 * MINUTOS_PREVISTAS_DIA,
                horasEmFalta: 0,
                horasExtras: 10,
                valorHorasExtras: 161,
                efetividade: (320 / 310) * 100,
                reducaoPercentual: 0,
                valor: 0,
                tipo: TIPO_DEDUCAO_ASSIDUIDADE
            }
        ]
    );
});

test("considera ausência de registos como zero horas trabalhadas e desconta o salário base", async () => {
    const executor = criarExecutor([linha(1, 0, 5_000, 0)]);

    const [reducao] = await computarReducoesAssiduidade("2026-10", executor);

    assert.equal(reducao.semRegistos, true);
    assert.equal(reducao.efetividade, 0);
    assert.equal(reducao.horasEmFalta, 310);
    assert.equal(reducao.reducaoPercentual, 100);
    assert.equal(reducao.valor, 5_000);
    assert.equal(reducao.horasExtras, 0);
    assert.equal(reducao.valorHorasExtras, 0);
});

test("paga as horas acima da meta mensal ao valor da hora normal", async () => {
    const executor = criarExecutor([linha(1, 19_207, 5_000)]);

    const [reducao] = await computarReducoesAssiduidade("2026-10", executor);

    assert.equal(reducao.horasEmFalta, 0);
    assert.equal(reducao.valor, 0);
    assert.equal(reducao.horasExtrasMin, 607);
    assert.equal(reducao.horasExtras, 607 / 60);
    assert.equal(reducao.valorHorasExtras, 163);
});

test("ajusta as horas previstas ao número de dias do mês", async () => {
    const executor = criarExecutor([linha(1, 280 * 60, 5_000, 29)]);

    const [reducao] = await computarReducoesAssiduidade("2024-02", executor);

    assert.equal(reducao.previstas, 29 * MINUTOS_PREVISTAS_DIA);
    assert.equal(reducao.horasEmFalta, 10);
    assert.equal(reducao.valor, 172);
});

test("conta faltas e sem_registo como zero horas efetivamente trabalhadas", async () => {
    const executor = criarExecutor([]);

    await computarReducoesAssiduidade("2026-10", executor);

    const consulta = executor.getQuery().sql;
    assert.match(consulta, /'falta_justificada'/);
    assert.match(consulta, /'falta_injustificada'/);
    assert.match(consulta, /'ausencia'/);
    assert.match(consulta, /'sem_registo'/);
    assert.match(consulta, /trabalhadas_ate_ontem_segundos/);
    assert.match(consulta, /trabalhadas_hoje_segundos/);
    assert.match(consulta, /hoje_fechado/);
    assert.match(consulta, /from assiduidade_ausencia aa/);
    assert.match(consulta, /aa\.assiduidade_id = a\.id/);
    assert.match(consulta, /greatest\(0,/);
});

test("corta o dia de hoje enquanto nao estiver fechado", () => {
    const inicioDoMes = diasConsideradosNoPeriodo("2026-12", "2026-12-01");
    assert.equal(inicioDoMes.diasAteOntem, 0);
    assert.equal(inicioDoMes.hojeNoPeriodo, true);

    const meioDoMes = diasConsideradosNoPeriodo("2026-12", "2026-12-15");
    assert.equal(meioDoMes.diasAteOntem, 14);
    assert.equal(meioDoMes.hoje, "2026-12-15");
    assert.equal(meioDoMes.hojeNoPeriodo, true);
});

test("meses passados contam o mes inteiro e meses futuros valem zero", () => {
    const outubro = diasConsideradosNoPeriodo("2026-10", "2026-12-01");
    assert.equal(outubro.diasAteOntem, 31);
    assert.equal(outubro.hojeNoPeriodo, false);

    const futuro = diasConsideradosNoPeriodo("2027-01", "2026-12-01");
    assert.equal(futuro.diasAteOntem, 0);
    assert.equal(futuro.hojeNoPeriodo, false);
});

test("limita a estimativa aos dias do intervalo pedido pelo relatorio", async () => {
    const executor = criarExecutor([linha(1, 0, 5_000, 10)]);

    const [reducao] = await computarReducoesAssiduidade(
        "2026-10",
        executor,
        { de: "2026-10-01", ate: "2026-10-15" }
    );

    assert.equal(reducao.diasConsiderados, 15);
    assert.equal(reducao.previstas, 15 * MINUTOS_PREVISTAS_DIA);
    assert.equal(reducao.dataReferencia, "2026-10-15");
});

test("rejeita período inválido antes de consultar a base de dados", async () => {
    let consultado = false;
    const executor = {
        async execute() {
            consultado = true;
            return { rows: [] };
        }
    };

    await assert.rejects(
        computarReducoesAssiduidade("2026-13", executor),
        (error) => error.status === 400
    );
    assert.equal(consultado, false);
});
