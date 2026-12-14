
import * as teacherService from "../services/teacherService.js";
import * as activityService from "../services/activityService.js";
import { recordAudit } from "../services/auditService.js";
import {
  ok, created, requireString, optionalString, optionalDate, requireNumber, HttpError
} from "../utils/http.js";

const ACTIVITY_STATUS = ["DRAFT", "OPEN", "CLOSED", "ARCHIVED"];
const MODES = ["INDIVIDUAL", "GROUP"];

function parseActivityBody(body, { partial = false } = {}) {
  const data = {};

  if (!partial || body.title !== undefined) data.title = requireString(body.title, "title");
  if (body.description !== undefined) data.description = optionalString(body.description, "description");
  if (body.instructions !== undefined) data.instructions = optionalString(body.instructions, "instructions");

  // Turma e disciplina são fixas (curso único). Professores por papel:
  // documentTeacherIds (avaliam os documentos) e presentationTeacherIds (avaliam a apresentação);
  // teacherIds = os dois papéis ao mesmo tempo.
  const idList = (v, name) => {
    if (!Array.isArray(v) || v.some(t => typeof t !== "string" || !t)) throw new HttpError(400, `${name} deve ser uma lista de professores.`);
    return v;
  };
  if (body.teacherIds !== undefined) data.teacherIds = idList(body.teacherIds, "teacherIds");
  else if (body.teacherId) data.teacherIds = [String(body.teacherId)];
  if (body.documentTeacherIds !== undefined) data.documentTeacherIds = idList(body.documentTeacherIds, "documentTeacherIds");
  if (body.presentationTeacherIds !== undefined) data.presentationTeacherIds = idList(body.presentationTeacherIds, "presentationTeacherIds");
  if (body.documentCriteria !== undefined) data.documentCriteria = body.documentCriteria;
  if (body.presentationCriteria !== undefined) data.presentationCriteria = body.presentationCriteria;
  if (body.rubricVersionId !== undefined) data.rubricVersionId = optionalString(body.rubricVersionId, "rubricVersionId");

  if (body.mode !== undefined) {
    if (!MODES.includes(body.mode)) throw new HttpError(400, "mode deve ser INDIVIDUAL ou GROUP.");
    data.mode = body.mode;
  }
  if (body.status !== undefined) {
    if (!ACTIVITY_STATUS.includes(body.status)) throw new HttpError(400, "status inválido.");
    data.status = body.status;
  }

  if (body.openDate !== undefined) data.openDate = optionalDate(body.openDate, "openDate");
  if (body.dueDate !== undefined) data.dueDate = optionalDate(body.dueDate, "dueDate");

  if (body.allowedFormats !== undefined) {
    if (!Array.isArray(body.allowedFormats)) throw new HttpError(400, "allowedFormats deve ser uma lista.");
    data.allowedFormats = body.allowedFormats.map(f => String(f).toLowerCase().replace(/^\./, "").trim());
  }
  if (body.maxFileSizeMb !== undefined) data.maxFileSizeMb = requireNumber(body.maxFileSizeMb, "maxFileSizeMb", { min: 1, max: 500 });
  if (body.maxFiles !== undefined) data.maxFiles = requireNumber(body.maxFiles, "maxFiles", { min: 1, max: 50 });
  if (body.allowResubmission !== undefined) data.allowResubmission = Boolean(body.allowResubmission);

  if (data.openDate && data.dueDate && data.dueDate < data.openDate) {
    throw new HttpError(400, "O prazo (dueDate) não pode ser anterior à abertura (openDate).");
  }
  return data;
}

export async function create(req, res) {
  const data = parseActivityBody(req.body);
  const activity = await activityService.createActivity(req.user.id, data);
  await recordAudit({ actorUserId: req.user.id, action: "CREATE", entity: "Activity", entityId: activity.id });
  return created(res, activity, "Atividade criada.");
}

export async function list(req, res) {
  const { teacherId, status } = req.query;
  const activities = await activityService.listActivities({ teacherId, status });
  // Professor enxerga apenas as atividades das suas turmas (ou em que é responsável).
  if (req.user.role === "TEACHER") {
    const teacher = await teacherService.getTeacherByUser(req.user.id);
    const roles = await teacherService.rolesByActivity(teacher);
    return ok(res, activities.filter(a => roles.has(a.id)).map(a => ({ ...a, myRoles: roles.get(a.id) })));
  }
  return ok(res, activities);
}

export async function getById(req, res) {
  const activity = await activityService.getActivity(req.params.id);
  // Mesma regra da listagem: o professor só vê as atividades em que é avaliador.
  if (req.user.role === "TEACHER") {
    const teacher = await teacherService.getTeacherByUser(req.user.id);
    if (!(await teacherService.rolesByActivity(teacher)).has(activity.id)) throw new HttpError(403, "Atividade não vinculada a você.");
  }
  return ok(res, activity);
}

export async function update(req, res) {
  const data = parseActivityBody(req.body, { partial: true });
  const activity = await activityService.updateActivity(req.params.id, data);
  await recordAudit({ actorUserId: req.user.id, action: "UPDATE", entity: "Activity", entityId: activity.id });
  return ok(res, activity, "Atividade atualizada.");
}

export async function setStatus(req, res) {
  if (!ACTIVITY_STATUS.includes(req.body.status)) throw new HttpError(400, "status inválido.");
  const activity = await activityService.setStatus(req.params.id, req.body.status);
  await recordAudit({ actorUserId: req.user.id, action: "STATUS", entity: "Activity", entityId: activity.id, details: { status: req.body.status } });
  return ok(res, activity, "Status atualizado.");
}

export async function remove(req, res) {
  const result = await activityService.deleteActivity(req.params.id);
  await recordAudit({ actorUserId: req.user.id, action: "DELETE", entity: "Activity", entityId: result.id });
  return ok(res, result, "Atividade removida.");
}

// Critérios da atividade (parte DOCUMENT = documentos; PRESENTATION = apresentação).
export async function addCriterion(req, res) {
  const activity = await activityService.addCriterion(req.user.id, req.params.id, String(req.body.part || ""), req.body);
  await recordAudit({ actorUserId: req.user.id, action: "ADD_CRITERION", entity: "Activity", entityId: req.params.id, details: { after: { title: req.body.title, weight: req.body.weight ?? 1, maxPoints: req.body.maxPoints } } });
  return created(res, activity, "Critério adicionado.");
}

export async function removeCriterion(req, res) {
  const { activity, removed } = await activityService.removeCriterion(req.user.id, req.params.id, req.params.criterionId);
  await recordAudit({ actorUserId: req.user.id, action: "DELETE_CRITERION", entity: "Activity", entityId: req.params.id, details: { before: removed } });
  return ok(res, activity, "Critério excluído.");
}
