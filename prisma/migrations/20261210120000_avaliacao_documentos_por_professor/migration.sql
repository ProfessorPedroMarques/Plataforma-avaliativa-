-- Avaliação dos DOCUMENTOS por professor (cada professor tem a sua; a nota do grupo é a média).
-- Migração ADITIVA: só cria tabelas e copia as notas já lançadas. Nada é apagado ou alterado.

-- CreateTable
CREATE TABLE "document_evaluations" (
    "id" TEXT NOT NULL,
    "activityId" TEXT NOT NULL,
    "submissionId" TEXT NOT NULL,
    "teacherId" TEXT NOT NULL,
    "feedback" TEXT,
    "score" DECIMAL(8,2),
    "maxScore" DECIMAL(8,2),
    "complete" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "document_evaluations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "document_scores" (
    "id" TEXT NOT NULL,
    "evaluationId" TEXT NOT NULL,
    "criterionId" TEXT NOT NULL,
    "score" DECIMAL(8,2) NOT NULL,
    "comment" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "document_scores_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "document_evaluations_activityId_idx" ON "document_evaluations"("activityId");

-- CreateIndex
CREATE UNIQUE INDEX "document_evaluations_submissionId_teacherId_key" ON "document_evaluations"("submissionId", "teacherId");

-- CreateIndex
CREATE UNIQUE INDEX "document_scores_evaluationId_criterionId_key" ON "document_scores"("evaluationId", "criterionId");

-- AddForeignKey
ALTER TABLE "document_evaluations" ADD CONSTRAINT "document_evaluations_activityId_fkey" FOREIGN KEY ("activityId") REFERENCES "activities"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "document_evaluations" ADD CONSTRAINT "document_evaluations_submissionId_fkey" FOREIGN KEY ("submissionId") REFERENCES "submissions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "document_evaluations" ADD CONSTRAINT "document_evaluations_teacherId_fkey" FOREIGN KEY ("teacherId") REFERENCES "teachers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "document_scores" ADD CONSTRAINT "document_scores_evaluationId_fkey" FOREIGN KEY ("evaluationId") REFERENCES "document_evaluations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "document_scores" ADD CONSTRAINT "document_scores_criterionId_fkey" FOREIGN KEY ("criterionId") REFERENCES "criteria"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- =====================================================================
-- PRESERVAÇÃO DAS NOTAS JÁ LANÇADAS
-- Até esta versão a nota dos documentos era UMA só por aluno (sem professor).
-- Ela é copiada para uma avaliação do professor que a lançou:
--   1) quem salvou por último (histórico de auditoria SAVE_DOCUMENT_SCORES);
--   2) senão, o autor do comentário geral dos documentos;
--   3) senão, o primeiro professor avaliador dos documentos da atividade.
-- As notas originais (criterion_scores, feedbacks) continuam intactas.
-- =====================================================================

-- Um resultado de referência por entrega (as notas do grupo são iguais para todos os integrantes).
CREATE TEMP TABLE "_doc_backfill" AS
SELECT DISTINCT ON (r."submissionId")
  r."submissionId" AS submission_id,
  s."activityId"   AS activity_id,
  r."id"           AS result_id
FROM "evaluation_results" r
JOIN "submissions" s ON s."id" = r."submissionId"
WHERE EXISTS (
  SELECT 1 FROM "criterion_scores" cs
  JOIN "criteria" c ON c."id" = cs."criterionId"
  WHERE cs."resultId" = r."id" AND c."scope" <> 'INDIVIDUAL'
)
ORDER BY r."submissionId", (r."status" = 'REVISED'), r."createdAt";

ALTER TABLE "_doc_backfill" ADD COLUMN teacher_id TEXT;

UPDATE "_doc_backfill" b SET teacher_id = COALESCE(
  (SELECT t."id" FROM "audit_logs" a JOIN "teachers" t ON t."userId" = a."actorUserId"
    WHERE a."action" = 'SAVE_DOCUMENT_SCORES' AND a."entityId" = b.submission_id
    ORDER BY a."createdAt" DESC LIMIT 1),
  (SELECT t."id" FROM "feedbacks" f JOIN "teachers" t ON t."userId" = f."authorId"
    WHERE f."resultId" = b.result_id AND f."type" = 'GENERAL'
    ORDER BY f."createdAt" DESC LIMIT 1),
  (SELECT ae."teacherId" FROM "activity_evaluators" ae
    WHERE ae."activityId" = b.activity_id AND ae."documents" = true
    ORDER BY ae."createdAt" LIMIT 1)
);

INSERT INTO "document_evaluations" ("id", "activityId", "submissionId", "teacherId", "feedback", "complete", "createdAt", "updatedAt")
SELECT gen_random_uuid()::text, b.activity_id, b.submission_id, b.teacher_id,
  (SELECT f."content" FROM "feedbacks" f WHERE f."resultId" = b.result_id AND f."type" = 'GENERAL'
    ORDER BY f."createdAt" DESC LIMIT 1),
  false, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "_doc_backfill" b
WHERE b.teacher_id IS NOT NULL
ON CONFLICT ("submissionId", "teacherId") DO NOTHING;

INSERT INTO "document_scores" ("id", "evaluationId", "criterionId", "score", "comment", "createdAt", "updatedAt")
SELECT gen_random_uuid()::text, de."id", cs."criterionId", cs."score", cs."comment", cs."createdAt", CURRENT_TIMESTAMP
FROM "_doc_backfill" b
JOIN "document_evaluations" de ON de."submissionId" = b.submission_id AND de."teacherId" = b.teacher_id
JOIN "criterion_scores" cs ON cs."resultId" = b.result_id
JOIN "criteria" c ON c."id" = cs."criterionId" AND c."scope" <> 'INDIVIDUAL'
ON CONFLICT ("evaluationId", "criterionId") DO NOTHING;

-- Nota, máximo e "completa" de cada avaliação copiada (critérios ativos de documento da rubrica).
UPDATE "document_evaluations" de SET
  "score" = COALESCE((
    SELECT ROUND(SUM(ds."score" * COALESCE(NULLIF(c."weight", 0), 1)), 2)
    FROM "document_scores" ds JOIN "criteria" c ON c."id" = ds."criterionId"
    WHERE ds."evaluationId" = de."id" AND c."active" = true
  ), 0),
  "maxScore" = COALESCE((
    SELECT ROUND(SUM(c."maxPoints" * COALESCE(NULLIF(c."weight", 0), 1)), 2)
    FROM "activities" a JOIN "criteria" c ON c."rubricVersionId" = a."rubricVersionId"
    WHERE a."id" = de."activityId" AND c."active" = true AND c."scope" <> 'INDIVIDUAL'
  ), 0),
  "complete" = EXISTS (
    SELECT 1 FROM "activities" a JOIN "criteria" c ON c."rubricVersionId" = a."rubricVersionId"
    WHERE a."id" = de."activityId" AND c."active" = true AND c."scope" <> 'INDIVIDUAL'
  ) AND NOT EXISTS (
    SELECT 1 FROM "activities" a JOIN "criteria" c ON c."rubricVersionId" = a."rubricVersionId"
    WHERE a."id" = de."activityId" AND c."active" = true AND c."scope" <> 'INDIVIDUAL' AND c."required" = true
      AND NOT EXISTS (SELECT 1 FROM "document_scores" ds WHERE ds."evaluationId" = de."id" AND ds."criterionId" = c."id")
  );

DROP TABLE "_doc_backfill";
