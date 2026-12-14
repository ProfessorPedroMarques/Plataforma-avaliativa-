import * as consolidation from "../services/consolidationService.js";
import { previewMerge, mergeActivities } from "../services/mergeService.js";
import { buildGradesReport } from "../services/reportService.js";
import { recordAudit, listAudit } from "../services/auditService.js";
import { ok, created, optionalString, optionalDate, requireNumber } from "../utils/http.js";

export async function overview(req, res) {
  const { activityId, groupId } = req.query;
  return ok(res, await consolidation.overview({ activityId: optionalString(activityId, "activityId") || undefined, groupId: optionalString(groupId, "groupId") || undefined }));
}

export async function previewRule(req, res) {
  return ok(res, await consolidation.previewRule(req.body));
}

export async function confirmRule(req, res) {
  return created(res, await consolidation.confirmRule(req.user.id, req.body || {}), "Regra de consolidação confirmada.");
}

export async function publish(req, res) {
  const r = await consolidation.publishGroup(req.user.id, req.params.activityId, req.params.groupId, req.body || {});
  return ok(res, r, `Notas do grupo ${r.group} publicadas (versão ${r.version}).`);
}

// Unificação de atividades duplicadas: :activityId é a origem; targetId, a que permanece.
export async function previewActivityMerge(req, res) {
  return ok(res, await previewMerge(req.user.id, req.params.activityId, optionalString(req.body?.targetId, "targetId")));
}

export async function mergeActivity(req, res) {
  const r = await mergeActivities(req.user.id, req.params.activityId, optionalString(req.body?.targetId, "targetId"), { confirm: req.body?.confirm });
  return ok(res, r, `Atividades unificadas em "${r.target.title}".`);
}

// PDF geral, por grupo (?groupId) ou por aluno (?studentId); ?activityId limita a uma atividade.
export async function pdf(req, res) {
  const filter = {};
  for (const f of ["activityId", "groupId", "studentId"]) filter[f] = optionalString(req.query[f], f) || undefined;
  const { buffer, filename, scope } = await buildGradesReport(filter);
  await recordAudit({ actorUserId: req.user.id, action: "GENERATE_REPORT", entity: "Report", details: { scope, ...filter, filename } });
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  res.setHeader("Cache-Control", "private, no-store");
  return res.end(buffer);
}

export async function audit(req, res) {
  const { action, entity, from, to, page } = req.query;
  const end = optionalDate(to, "to");
  // Só a data: inclui o dia inteiro.
  if (end && /^\d{4}-\d{2}-\d{2}$/.test(String(to))) end.setUTCHours(26, 59, 59, 999);
  const start = optionalDate(from, "from");
  if (start && /^\d{4}-\d{2}-\d{2}$/.test(String(from))) start.setUTCHours(3);
  return ok(res, await listAudit({
    action: optionalString(action, "action") || undefined, entity: optionalString(entity, "entity") || undefined,
    from: start, to: end, page: page ? Math.floor(requireNumber(page, "page", { min: 1, max: 100000 })) : 1
  }));
}
