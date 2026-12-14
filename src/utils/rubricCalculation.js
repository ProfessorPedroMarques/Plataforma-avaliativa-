
// =====================================================================
// FONTE ÚNICA DE CÁLCULO DE NOTAS
// ---------------------------------------------------------------------
// Toda pontuação final da plataforma DEVE passar por esta função.
// Não crie fórmulas paralelas em controllers/services: importe daqui.
//
// Regra (definida pela coordenação):
//   • Critérios de DOCUMENTO  (scope = GROUP)      → NOTA DO GRUPO
//       notaGrupo      = Σ (nota_i × peso_i)   dos critérios de documento
//   • Critérios de APRESENTAÇÃO (scope = INDIVIDUAL) → nota da apresentação
//       notaApresent.  = Σ (nota_i × peso_i)   dos critérios de apresentação
//   • NOTA INDIVIDUAL FINAL do aluno = notaGrupo + notaApresentação
//
// Com peso 1 (padrão), é a soma simples das notas lançadas.
// =====================================================================

function toNumber(value) {
  if (value === null || value === undefined) return 0;
  const n = typeof value === "object" && typeof value.toNumber === "function"
    ? value.toNumber()
    : Number(value);
  return Number.isFinite(n) ? n : 0;
}

const round2 = (n) => Number(n.toFixed(2));

// Valida uma pontuação individual contra o máximo do critério.
export function validateCriterionScore(score, maxPoints) {
  const s = Number(score);
  const max = toNumber(maxPoints);
  if (!Number.isFinite(s) || s < 0) {
    return { valid: false, message: "Pontuação não pode ser negativa ou inválida." };
  }
  if (s > max) {
    return { valid: false, message: `Pontuação ${s} excede o máximo do critério (${max}).` };
  }
  return { valid: true };
}

// criteria: [{ id, weight, maxPoints, scope }]  (scope: "GROUP" | "INDIVIDUAL"; ausente = GROUP)
// scores:   { [criterionId]: score }
// (totalPoints é aceito por compatibilidade, mas não é usado: a nota é soma.)
export function calculateResult({ criteria, scores }) {
  let groupScore = 0, groupMax = 0, individualScore = 0, individualMax = 0;
  const breakdown = [];

  for (const c of criteria) {
    const weight = toNumber(c.weight) || 1;
    const max = toNumber(c.maxPoints);
    const score = toNumber(scores[c.id]);
    const isIndividual = c.scope === "INDIVIDUAL";

    if (isIndividual) { individualScore += score * weight; individualMax += max * weight; }
    else { groupScore += score * weight; groupMax += max * weight; }

    breakdown.push({ criterionId: c.id, scope: isIndividual ? "INDIVIDUAL" : "GROUP", score, maxPoints: max, weight });
  }

  return {
    groupScore: round2(groupScore),
    groupMax: round2(groupMax),
    individualScore: round2(individualScore),
    individualMax: round2(individualMax),
    finalScore: round2(groupScore + individualScore),
    maxScore: round2(groupMax + individualMax),
    breakdown
  };
}

// Garante que todos os critérios obrigatórios foram pontuados.
export function validateRequiredCriteria(criteria, scores) {
  const missing = criteria
    .filter(c => c.required)
    .filter(c => scores[c.id] === undefined || scores[c.id] === null || scores[c.id] === "")
    .map(c => c.title || c.id);
  return { valid: missing.length === 0, missing };
}

// =====================================================================
// APRESENTAÇÃO (estrutura independente dos critérios de documento)
// ---------------------------------------------------------------------
// Nota de UMA avaliação (um professor avaliando um aluno):
//   nota = Σ (nota_do_critério × peso)        máximo = Σ (máximo × peso)
// Só entram os critérios ATIVOS. A avaliação está "completa" quando todos
// os critérios ativos têm nota.
//
// Nota de apresentação do ALUNO = média das avaliações completas da banca
// (com um único professor, é a nota dele). Sem avaliação completa, usa a
// média das parciais apenas para exibição (não conclui a nota).
//
// NOTA FINAL = nota do grupo (documentos) + nota da apresentação.
// =====================================================================

// criteria: [{ id, maxPoints, weight }] (somente ativos); scores: { [criterionId]: score }
export function calculatePresentation({ criteria, scores }) {
  let score = 0, max = 0, filled = 0;
  for (const c of criteria) {
    const w = toNumber(c.weight ?? 1) || 1;
    const m = toNumber(c.maxPoints);
    max += m * w;
    const raw = scores[c.id];
    if (raw !== undefined && raw !== null && raw !== "") { score += toNumber(raw) * w; filled++; }
  }
  return {
    score: Number(score.toFixed(2)),
    max: Number(max.toFixed(2)),
    complete: criteria.length > 0 && filled === criteria.length
  };
}

// evaluations: [{ score, complete }] → { score, complete, count }
export function averagePresentation(evaluations) {
  const done = evaluations.filter(e => e.complete);
  const base = done.length ? done : evaluations;
  if (!base.length) return { score: 0, complete: false, count: 0 };
  const avg = base.reduce((s, e) => s + toNumber(e.score), 0) / base.length;
  return { score: Number(avg.toFixed(2)), complete: done.length > 0, count: done.length };
}

// =====================================================================
// ESCALA 0 A 10
// ---------------------------------------------------------------------
// Os pontos continuam sendo somados como acima; para o aluno a nota é
// convertida para 0 a 10:   nota10 = pontos ÷ pontos_máximos × 10
//
// • Nota de UM professor  = (documentos + apresentação dele) ÷ (máx. das partes que ele avaliou) × 10
// • MÉDIA GERAL do aluno  = (média dos documentos + média da apresentação) ÷ (máx. total) × 10
//   (quando todos os professores avaliam as duas partes, é a média das notas dos professores)
// =====================================================================
export function toScale10(score, max) {
  const m = toNumber(max);
  if (m <= 0) return null;
  return round2(Math.min(10, Math.max(0, (toNumber(score) / m) * 10)));
}

// =====================================================================
// CONSOLIDAÇÃO (escala 0 a 10)
// ---------------------------------------------------------------------
// • Média individual = soma das notas individuais válidas ÷ quantidade
// • Nota geral do grupo = documentos e apresentação, pela regra confirmada pelo ADMIN
// • Nota final individual = (média individual + nota geral do grupo) ÷ 2
//
// Arredondamento: 2 casas, meio para cima, aplicado a cada valor apresentado. O passo
// seguinte usa o valor já arredondado, para que a conta possa ser refeita à mão a partir
// do relatório. As contas são feitas em centésimos inteiros (sem erro de ponto flutuante).
// =====================================================================
const cents = (v) => Math.round(toNumber(v) * 100);

// Média simples. Lista vazia → null (pendente nunca vira zero).
export function average(values) {
  if (!values.length) return null;
  return Math.round(values.reduce((s, v) => s + cents(v), 0) / values.length) / 100;
}

// parts: [{ grade, weight }] → média ponderada; null se faltar alguma nota.
export function weightedAverage(parts) {
  if (!parts.length || parts.some(p => p.grade === null || p.grade === undefined)) return null;
  const total = parts.reduce((s, p) => s + cents(p.weight), 0);
  if (total <= 0) return null;
  return Math.round(parts.reduce((s, p) => s + cents(p.grade) * cents(p.weight), 0) / total) / 100;
}

// Uma avaliação por professor (a última da lista prevalece) e somente as concluídas.
export function validEvaluations(evaluations) {
  const byTeacher = new Map();
  for (const e of evaluations) if (e.complete) byTeacher.set(e.teacherId, e);
  return [...byTeacher.values()];
}

export function finalIndividualGrade(individualAverage, groupGrade) {
  if (individualAverage === null || groupGrade === null) return null;
  return average([individualAverage, groupGrade]);
}
