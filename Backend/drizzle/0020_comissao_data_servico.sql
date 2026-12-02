-- A comissao pertence ao mes do servico. Corrige linhas antigas que foram
-- geradas/regeneradas noutro dia (por exemplo, ao liquidar um atendimento
-- antigo) para a receita e a comissao coincidirem no mesmo periodo.
UPDATE "comissao" c
   SET "criado_em" = a."data_hora"
  FROM "atendimento_servico" s
  JOIN "atendimento" a ON a."id" = s."atendimento_id"
 WHERE c."atendimento_servico_id" = s."id"
   AND c."estado" <> 'Paga'
   AND c."criado_em"::date <> a."data_hora"::date;--> statement-breakpoint

-- Recalcula as folhas ainda abertas com as comissoes corrigidas e o salario
-- base atual do funcionario. Aprovadas/pagas ficam fechadas.
UPDATE "processamento_salarial" p
   SET "salario_base" = f."salario",
       "total_comissoes" = t."total_comissoes",
       "total_a_pagar" = f."salario" + t."total_comissoes"
                         + p."valor_horas_extras" - p."total_deducoes"
  FROM (
      SELECT p2."id",
             coalesce(sum(c."valor_comissao"), 0)::int AS "total_comissoes"
        FROM "processamento_salarial" p2
        LEFT JOIN "comissao" c
          ON c."funcionario_id" = p2."funcionario_id"
         AND c."estado" = 'Elegivel'
         AND c."criado_em"::date BETWEEN p2."periodo_inicio" AND p2."periodo_fim"
        LEFT JOIN "atendimento_servico" s ON s."id" = c."atendimento_servico_id"
        LEFT JOIN "atendimento" a ON a."id" = s."atendimento_id"
       WHERE p2."estado" = 'Preparado'
         AND (c."id" IS NULL OR a."estado" <> 'Anulado')
       GROUP BY p2."id"
  ) t,
  "funcionario" f
 WHERE p."id" = t."id"
   AND f."id" = p."funcionario_id";
