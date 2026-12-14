
import { Router } from "express";
import { authenticateToken } from "../middlewares/authMiddleware.js";
import { authorizeRole } from "../middlewares/authorizeRole.js";
import { asyncHandler } from "../utils/http.js";
import * as c from "../controllers/adminController.js";
import * as pr from "../controllers/presentationController.js";
import * as co from "../controllers/consolidationController.js";
import * as cr from "../controllers/criteriaController.js";

const router = Router();

router.use(authenticateToken, authorizeRole("ADMIN"));

// Visão geral (painel do administrador; somente leitura)
router.get("/overview", asyncHandler(c.overview));

// Usuários
router.get("/users", asyncHandler(c.listUsers));
router.post("/teachers", asyncHandler(c.createTeacher));
router.post("/students", asyncHandler(c.createStudent));
router.post("/users/:id/reset-password", asyncHandler(c.resetPassword));

// Alunos (turma única: matrícula automática) e vínculo com grupo
router.get("/students", asyncHandler(c.listStudents));
router.put("/students/:studentId/group", asyncHandler(c.setStudentGroup));

// Grupos / equipes
router.get("/groups", asyncHandler(c.listGroups));
router.post("/groups", asyncHandler(c.createGroup));
router.patch("/groups/:id", asyncHandler(c.renameGroup));
router.delete("/groups/:id", asyncHandler(c.deleteGroup));
router.post("/groups/:id/members", asyncHandler(c.addMember));
router.delete("/groups/:id/members/:studentId", asyncHandler(c.removeMember));

// Critérios de Avaliação da Apresentação (independentes dos critérios de documento)
router.get("/presentation-criteria", asyncHandler(pr.listCriteria));
router.post("/presentation-criteria", asyncHandler(pr.createCriterion));
router.put("/presentation-criteria/order", asyncHandler(pr.reorderCriteria));
router.patch("/presentation-criteria/:id", asyncHandler(pr.updateCriterion));
router.delete("/presentation-criteria/:id", asyncHandler(pr.deleteCriterion));

// Gerenciamento de critérios avaliativos (:type = documents | presentation)
router.get("/criteria/:type", asyncHandler(cr.list));
router.put("/criteria/:type/order", asyncHandler(cr.reorder));
router.post("/criteria/:type/:id/preview", asyncHandler(cr.preview));
router.patch("/criteria/:type/:id", asyncHandler(cr.update));
router.delete("/criteria/:type/:id", asyncHandler(cr.remove));

// Relatórios e consolidação de notas
router.get("/consolidation", asyncHandler(co.overview));
router.post("/consolidation/rule/preview", asyncHandler(co.previewRule));
router.post("/consolidation/rule", asyncHandler(co.confirmRule));
router.post("/consolidation/activities/:activityId/groups/:groupId/publish", asyncHandler(co.publish));
router.post("/consolidation/activities/:activityId/merge/preview", asyncHandler(co.previewActivityMerge));
router.post("/consolidation/activities/:activityId/merge", asyncHandler(co.mergeActivity));
router.get("/reports/grades.pdf", asyncHandler(co.pdf));

// Auditoria (somente leitura)
router.get("/audit", asyncHandler(co.audit));

export default router;
