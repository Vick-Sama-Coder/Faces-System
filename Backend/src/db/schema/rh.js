import { sql } from 'drizzle-orm';
import {
    pgTable,
    integer,
    varchar,
    date,
    time,
    timestamp,
    numeric,
    uniqueIndex,
    index,
    check
} from 'drizzle-orm/pg-core';
import { usuario } from './acesso.js';

// Funcionarios do salao. A ligacao a uma conta de acesso e opcional.
export const funcionario = pgTable('funcionario', {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    nome: varchar('nome', { length: 100 }).notNull(),
    telefone: varchar('telefone', { length: 20 }),
    documento: varchar('documento', { length: 50 }).unique(),
    cargo: varchar('cargo', { length: 100 }),
    data_admissao: date('data_admissao'),
    salario: integer('salario').notNull(),
    comissao_percentual: numeric('comissao_percentual', { precision: 5, scale: 2 }).notNull().default('30.00'),
    estado: varchar('estado', { length: 20 }).notNull().default('Ativo'),
    id_usuario: integer('id_usuario').unique().references(() => usuario.id),
    data_criacao: timestamp('data_criacao').notNull().defaultNow()
}, (table) => [
    check('funcionario_comissao_percentual_check', sql`${table.comissao_percentual} between 0 and 100`)
]);

// Programacao semanal de um funcionario.
export const horarioFuncionario = pgTable('horario_funcionario', {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    funcionario_id: integer('funcionario_id').notNull().references(() => funcionario.id),
    dia_semana: integer('dia_semana').notNull(),
    hora_entrada: time('hora_entrada').notNull(),
    hora_saida: time('hora_saida').notNull(),
    estado: varchar('estado', { length: 20 }).notNull().default('Ativo')
}, (table) => [
    check('horario_funcionario_dia_semana_check', sql`${table.dia_semana} between 0 and 6`)
]);

// Versao historica de cada turno substituido/removido. Permite reconstruir a
// programacao anterior sem manter linhas apagadas na tabela principal.
export const horarioFuncionarioHistorico = pgTable('horario_funcionario_historico', {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    funcionario_id: integer('funcionario_id').notNull().references(() => funcionario.id),
    dia_semana: integer('dia_semana').notNull(),
    hora_entrada: time('hora_entrada').notNull(),
    hora_saida: time('hora_saida').notNull(),
    estado: varchar('estado', { length: 20 }).notNull().default('Ativo'),
    substituido_em: timestamp('substituido_em').notNull().defaultNow(),
    substituido_por: integer('substituido_por').references(() => usuario.id)
}, (table) => [
    index('horario_funcionario_historico_funcionario_idx').on(table.funcionario_id),
    check('horario_funcionario_historico_dia_semana_check', sql`${table.dia_semana} between 0 and 6`)
]);

// Registo diario de assiduidade.
export const assiduidade = pgTable('assiduidade', {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    funcionario_id: integer('funcionario_id').notNull().references(() => funcionario.id),
    data: date('data').notNull().default(sql`current_date`),
    hora_entrada_real: time('hora_entrada_real'),
    hora_saida_real: time('hora_saida_real'),
    tipo_ocorrencia: varchar('tipo_ocorrencia', { length: 30 }),
    justificacao: varchar('justificacao', { length: 255 }),
    estado: varchar('estado', { length: 20 }).notNull().default('Registado'),
    registado_por: integer('registado_por').references(() => usuario.id),
    criado_em: timestamp('criado_em').notNull().defaultNow()
}, (table) => [
    uniqueIndex('assiduidade_funcionario_dia_unico').on(table.funcionario_id, table.data)
]);

// Ausencias parciais dentro de um dia de trabalho (varias por dia).
export const assiduidadeAusencia = pgTable('assiduidade_ausencia', {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    assiduidade_id: integer('assiduidade_id').notNull().references(() => assiduidade.id, { onDelete: 'cascade' }),
    hora_inicio: time('hora_inicio').notNull(),
    hora_fim: time('hora_fim').notNull(),
    motivo: varchar('motivo', { length: 255 }),
    registado_por: integer('registado_por').references(() => usuario.id),
    criado_em: timestamp('criado_em').notNull().defaultNow()
}, (table) => [
    index('assiduidade_ausencia_assiduidade_idx').on(table.assiduidade_id),
    check('assiduidade_ausencia_intervalo_check', sql`${table.hora_fim} > ${table.hora_inicio}`)
]);

// Processamento salarial mensal (base + comissoes + horas extras - deducoes).
// total_horas_extras/total_horas_em_falta guardam minutos; os valores ficam em MT.
export const processamentoSalarial = pgTable('processamento_salarial', {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    funcionario_id: integer('funcionario_id').notNull().references(() => funcionario.id),
    periodo_inicio: date('periodo_inicio').notNull(),
    periodo_fim: date('periodo_fim').notNull(),
    salario_base: integer('salario_base').notNull().default(0),
    total_comissoes: integer('total_comissoes').notNull().default(0),
    total_horas_extras: integer('total_horas_extras').notNull().default(0),
    valor_horas_extras: integer('valor_horas_extras').notNull().default(0),
    total_horas_em_falta: integer('total_horas_em_falta').notNull().default(0),
    valor_deducao_assiduidade: integer('valor_deducao_assiduidade').notNull().default(0),
    total_deducoes: integer('total_deducoes').notNull().default(0),
    total_a_pagar: integer('total_a_pagar').notNull().default(0),
    estado: varchar('estado', { length: 20 }).notNull().default('Preparado'),
    aprovado_por: integer('aprovado_por').references(() => usuario.id),
    data_aprovacao: timestamp('data_aprovacao'),
    data_pagamento: timestamp('data_pagamento'),
    criado_em: timestamp('criado_em').notNull().defaultNow()
}, (table) => [
    uniqueIndex('processamento_salarial_periodo_unico')
        .on(table.funcionario_id, table.periodo_inicio, table.periodo_fim)
]);

// Deducoes aplicadas a um processamento.
export const deducaoSalarial = pgTable('deducao_salarial', {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    processamento_id: integer('processamento_id').notNull().references(() => processamentoSalarial.id, { onDelete: 'cascade' }),
    tipo: varchar('tipo', { length: 50 }).notNull(),
    descricao: varchar('descricao', { length: 255 }),
    valor: integer('valor').notNull(),
    motivo: varchar('motivo', { length: 255 }),
    aprovado_por: integer('aprovado_por').references(() => usuario.id),
    criado_em: timestamp('criado_em').notNull().defaultNow()
}, (table) => [
    check('deducao_salarial_valor_check', sql`${table.valor} > 0`)
]);
