// Recalcula as notas AINDA NÃO PUBLICADAS (média de todos os professores + situação "pronta").
// Roda a cada publicação, depois das migrações. Notas publicadas nunca são alteradas aqui.
// Não interrompe a publicação em caso de erro: as notas também são recalculadas
// a cada avaliação salva e antes de publicar.
import dotenv from "dotenv";
import prisma from "../config/database.js";
import { refreshResult } from "../services/gradeService.js";

dotenv.config();

async function main() {
  const drafts = await prisma.evaluationResult.findMany({
    where: { status: "DRAFT", studentId: { not: null } }, select: { id: true }
  });
  let ok = 0;
  for (const r of drafts) {
    try { await refreshResult(prisma, r.id); ok++; }
    catch (error) { console.error(`Falha ao recalcular o resultado ${r.id}:`, error.message); }
  }
  const [evaluations, published] = await Promise.all([
    prisma.documentEvaluation.count(),
    prisma.evaluationResult.count({ where: { status: { in: ["PUBLISHED", "REVISED"] } } })
  ]);
  console.log(`NOTAS RECALCULADAS: ${ok} de ${drafts.length} em rascunho · ${published} publicada(s) preservada(s) · ${evaluations} avaliação(ões) de documentos por professor.`);
}

main()
  .catch(error => console.error("Aviso: recálculo das notas não concluído:", error.message))
  .finally(() => prisma.$disconnect());
