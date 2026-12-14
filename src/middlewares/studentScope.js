import prisma from "../config/database.js";
import { HttpError } from "../utils/http.js";

// Isolamento entre alunos e grupos. Usar SEMPRE após authorizeRole("STUDENT").
// O aluno e o grupo vêm do banco, a partir do usuário autenticado: req.scope = { studentId, name, group }.
// Se a requisição trouxer studentId/groupId de outra pessoa ou de outro grupo, responde 403.
export async function studentScope(req, res, next) {
  const student = await prisma.student.findUnique({
    where: { userId: req.user.id },
    include: {
      user: { select: { name: true } },
      groupMemberships: { orderBy: { joinedAt: "desc" }, take: 1, include: { group: { select: { id: true, name: true } } } }
    }
  });
  if (!student) throw new HttpError(403, "Usuário não possui perfil de estudante.");
  const group = student.groupMemberships[0]?.group || null;

  for (const source of [req.query, req.body]) {
    if (!source || typeof source !== "object") continue;
    if (source.studentId !== undefined && source.studentId !== student.id) throw new HttpError(403, "Você só pode acessar os seus próprios dados.");
    if (source.groupId !== undefined && source.groupId !== group?.id) throw new HttpError(403, "Você só pode acessar os dados do seu próprio grupo.");
  }
  req.scope = { studentId: student.id, name: student.user.name, group };
  return next();
}
