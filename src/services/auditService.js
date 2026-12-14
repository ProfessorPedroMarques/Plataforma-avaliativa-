import prisma from "../config/database.js";

// Registra uma ação no histórico de auditoria (AuditLog).
// Nunca deve quebrar o fluxo principal: em caso de falha, apenas loga.
// Exceção: com `db` (transação), a falha é propagada e desfaz a operação — usado nas
// alterações de critérios e notas, que não podem acontecer sem registro.
// Em alterações, `details` traz { before, after } com os valores anterior e posterior.
export async function recordAudit({ actorUserId, action, entity, entityId, details }, db) {
  const data = {
    actorUserId: actorUserId || null,
    action,
    entity,
    entityId: entityId || null,
    details: details || undefined
  };
  if (db) return db.auditLog.create({ data });
  try {
    await prisma.auditLog.create({ data });
  } catch (error) {
    console.error("Falha ao registrar auditoria:", error.message);
  }
}

// Consulta do ADMIN (somente leitura), com filtros e paginação.
export async function listAudit({ action, entity, actorUserId, from, to, page = 1, pageSize = 50 }) {
  const where = {
    ...(action ? { action } : {}), ...(entity ? { entity } : {}), ...(actorUserId ? { actorUserId } : {}),
    ...(from || to ? { createdAt: { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } } : {})
  };
  const [total, rows, actions] = await Promise.all([
    prisma.auditLog.count({ where }),
    prisma.auditLog.findMany({
      where, orderBy: { createdAt: "desc" }, skip: (page - 1) * pageSize, take: pageSize,
      include: { actor: { select: { name: true, role: true } } }
    }),
    prisma.auditLog.findMany({ distinct: ["action"], select: { action: true }, orderBy: { action: "asc" } })
  ]);
  return {
    total, page, pageSize, actions: actions.map(a => a.action),
    items: rows.map(r => ({
      id: r.id, at: r.createdAt, actor: r.actor?.name || "Sistema", role: r.actor?.role || null,
      action: r.action, entity: r.entity, entityId: r.entityId, details: r.details
    }))
  };
}
