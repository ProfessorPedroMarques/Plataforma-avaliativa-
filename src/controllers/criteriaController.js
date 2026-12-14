import * as criteria from "../services/criteriaService.js";
import { ok } from "../utils/http.js";

export async function list(req, res) {
  return ok(res, await criteria.listCriteria(req.params.type, { activityId: req.query.activityId }));
}

// Mostra o impacto real da mudança sem gravar nada.
export async function preview(req, res) {
  return ok(res, await criteria.previewChange(req.params.type, req.params.id, req.body || {}));
}

export async function update(req, res) {
  const r = await criteria.updateCriterion(req.user.id, req.params.type, req.params.id, req.body || {});
  return ok(res, r, r.unchanged ? "Nada mudou." : `Critério atualizado.${r.recalculated ? ` ${r.recalculated} resultado(s) recalculado(s).` : ""}`);
}

export async function remove(req, res) {
  const r = await criteria.deleteCriterion(req.user.id, req.params.type, req.params.id, req.body || {});
  return ok(res, r, r.archived ? "Critério retirado das avaliações. As notas e o histórico foram preservados." : "Critério excluído.");
}

export async function reorder(req, res) {
  await criteria.reorderCriteria(req.user.id, req.params.type, req.body?.ids, { activityId: req.body?.activityId });
  return ok(res, await criteria.listCriteria(req.params.type, { activityId: req.body?.activityId }), "Ordem atualizada.");
}
