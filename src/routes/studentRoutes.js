
import { Router } from "express";
import { authenticateToken } from "../middlewares/authMiddleware.js";
import { authorizeRole } from "../middlewares/authorizeRole.js";
import { studentScope } from "../middlewares/studentScope.js";
import { handleUpload } from "../middlewares/upload.js";
import { asyncHandler } from "../utils/http.js";
import * as c from "../controllers/studentController.js";

const router = Router();

// Toda a área do aluno exige papel STUDENT.
// studentScope descobre o aluno e o grupo dele NO BANCO e recusa IDs de terceiros.
router.use(authenticateToken, authorizeRole("STUDENT"), asyncHandler(studentScope));

// Atividades disponíveis
router.get("/activities", asyncHandler(c.listActivities));
router.get("/activities/:id", asyncHandler(c.getActivity));

// Minhas entregas
router.get("/submissions", asyncHandler(c.listSubmissions));
router.post("/submissions", asyncHandler(c.createSubmission));
router.get("/submissions/:id", asyncHandler(c.getSubmission));
router.patch("/submissions/:id", asyncHandler(c.updateSubmission));
router.post("/submissions/:id/files", handleUpload, asyncHandler(c.uploadFiles));
router.post("/submissions/:id/submit", asyncHandler(c.submit));
router.post("/submissions/:id/resubmit", asyncHandler(c.resubmit));

// Minhas Notas (somente resultados publicados)
router.get("/grades", asyncHandler(c.listGrades));
router.get("/grades/:resultId", asyncHandler(c.getGrade));

// Avaliações por professor, assim que concluídas (sem parâmetros: o aluno vem do token)
router.get("/evaluations", asyncHandler(c.evaluations));

// Meu desempenho (sem parâmetros: o grupo vem do usuário autenticado)
router.get("/performance", asyncHandler(c.performance));

// Download autorizado dos próprios arquivos
router.get("/files/:fileId/download", asyncHandler(c.downloadFile));

export default router;
