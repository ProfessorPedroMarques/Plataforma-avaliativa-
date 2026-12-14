import * as teacherService from "../services/teacherService.js";
import * as presentation from "../services/presentationService.js";
import * as criteria from "../services/criteriaService.js";
import { presentationScores } from "../services/scoreSnapshot.js";
import { recordAudit } from "../services/auditService.js";
import { ok, created } from "../utils/http.js";

// ---------- ADMIN: critérios da apresentação ----------
export async function listCriteria(req, res) {
  return ok(res, await presentation.listCriteria());
}
export async function createCriterion(req, res) {
  const data = await presentation.createCriterion(req.user.id, req.body || {});
  await recordAudit({ actorUserId: req.user.id, action: "CREATE", entity: "PresentationCriterion", details: { title: req.body?.title, after: data.criteria.find(c => c.title === String(req.body?.title || "").trim()) } });
  return created(res, data, "Critério de apresentação cadastrado.");
}
export async function updateCriterion(req, res) {
  // Mesmas regras (impacto, confirmação, auditoria) do Gerenciamento de critérios.
  await criteria.updateCriterion(req.user.id, "presentation", req.params.id, req.body || {});
  return ok(res, await presentation.listCriteria(), "Critério atualizado.");
}
export async function deleteCriterion(req, res) {
  const { archived } = await criteria.deleteCriterion(req.user.id, "presentation", req.params.id, req.body || {});
  return ok(res, { ...(await presentation.listCriteria()), archived }, archived ? "Critério removido das telas (mantido no histórico porque já foi usado em avaliações)." : "Critério excluído.");
}
export async function reorderCriteria(req, res) {
  await criteria.reorderCriteria(req.user.id, "presentation", req.body?.ids);
  return ok(res, await presentation.listCriteria(), "Ordem atualizada.");
}

// ---------- PROFESSOR: avaliação individual ----------
export async function teacherProjects(req, res) {
  const teacher = await teacherService.getTeacherByUser(req.user.id);
  return ok(res, await presentation.teacherProjects(teacher));
}
export async function openStudent(req, res) {
  const teacher = await teacherService.getTeacherByUser(req.user.id);
  return ok(res, await presentation.openStudent(teacher, req.params.activityId, req.params.studentId));
}
export async function saveStudent(req, res) {
  const teacher = await teacherService.getTeacherByUser(req.user.id);
  const { activityId, studentId } = req.params;
  const before = await presentationScores(activityId, studentId, teacher.id);
  const data = await presentation.saveStudent(teacher, activityId, studentId, req.body || {});
  await recordAudit({ actorUserId: req.user.id, action: "SAVE_PRESENTATION", entity: "Student", entityId: studentId, details: {
    activityId, teacherId: teacher.id, before, after: await presentationScores(activityId, studentId, teacher.id),
    ...(req.body?.justification ? { justification: String(req.body.justification) } : {}) } });
  return ok(res, data, "Avaliação da apresentação salva.");
}
