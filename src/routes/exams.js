import { appendAuditLog } from '../security/audit.js';
import { HttpError, requireAuth, requireModule, requirePermission, resolveTenantBranchId } from '../security/rbac.js';
import { parsePositiveInt } from '../security/sanitize.js';
import { generateRandomizedForms, getExamAnalytics, gradeOmrSubmission } from '../services/exams.js';
import { readJsonBody, sendJson } from './http.js';

export async function handleExamsRoutes({ req, res, db, tenant, subpath }) {
  if (!subpath.startsWith('/exams')) return false;

  const user = requireAuth(req, db, tenant);
  requireModule(tenant, 'exams');

  if (req.method === 'GET' && subpath === '/exams') {
    requirePermission(user, 'exams:read');
    const exams = db.prepare(`
      SELECT e.*,
        (SELECT COUNT(*) FROM exam_results er WHERE er.exam_id = e.id AND er.tenant_id = e.tenant_id) AS graded_count
      FROM exams e
      WHERE e.tenant_id = ?
      ORDER BY e.id DESC
    `).all(tenant.id);

    const questionBank = db.prepare(`
      SELECT * FROM question_bank WHERE tenant_id = ? ORDER BY id DESC
    `).all(tenant.id);

    return sendJson(res, 200, { exams, questionBank });
  }

  if (req.method === 'POST' && subpath === '/exams') {
    requirePermission(user, 'exams:write');
    const body = await readJsonBody(req);
    const title = String(body.title || '').trim();
    const grade = String(body.grade || '').trim();
    const answerKey = String(body.answerKey || '').toUpperCase().replace(/[^ABCD]/g, '');
    const examType = ['quiz', 'monthly', 'final'].includes(body.examType) ? body.examType : 'quiz';
    const maxScore = Number(body.maxScore || 20);
    const examDate = String(body.examDate || new Date().toISOString().slice(0, 10)).trim();
    const branchId = resolveTenantBranchId(db, tenant.id, body.branchId, user.branch_id);

    if (!title || !grade || !answerKey) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'عنوان الامتحان والصف ومفتاح الإجابة (A/B/C/D) مطلوبة');
    }

    const rawQIds = Array.isArray(body.questionIds)
      ? [...new Set(body.questionIds.map((id) => parsePositiveInt(id)).filter(Boolean))]
      : [];
    let qIds = [];
    if (rawQIds.length > 0) {
      const placeholders = rawQIds.map(() => '?').join(',');
      const validRows = db.prepare(`
        SELECT id FROM question_bank WHERE tenant_id = ? AND id IN (${placeholders})
      `).all(tenant.id, ...rawQIds);
      const validSet = new Set(validRows.map((r) => Number(r.id)));
      qIds = rawQIds.filter((id) => validSet.has(id));
    }
    const info = db.prepare(`
      INSERT INTO exams (tenant_id, branch_id, title, exam_type, grade, max_score, exam_date, answer_key, question_ids_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(tenantIdOrErr(tenant), branchId, title, examType, grade, maxScore, examDate, answerKey, JSON.stringify(qIds));

    const exam = db.prepare('SELECT * FROM exams WHERE id = ? AND tenant_id = ?').get(info.lastInsertRowid, tenant.id);
    appendAuditLog(db, {
      tenantId: tenant.id,
      userId: user.id,
      username: user.username,
      action: 'EXAM_CREATED',
      entity: 'exams',
      entityId: exam.id,
      details: { title, grade, maxScore },
    });

    return sendJson(res, 201, { exam });
  }

  if (req.method === 'POST' && subpath === '/exams/qbank') {
    requirePermission(user, 'exams:write');
    const body = await readJsonBody(req);
    const grade = String(body.grade || '').trim();
    const chapter = String(body.chapter || '').trim();
    const lesson = String(body.lesson || '').trim();
    const difficulty = ['easy', 'medium', 'hard'].includes(body.difficulty) ? body.difficulty : 'medium';
    const questionText = String(body.questionText || '').trim();
    const optionA = String(body.optionA || '').trim();
    const optionB = String(body.optionB || '').trim();
    const optionC = String(body.optionC || '').trim();
    const optionD = String(body.optionD || '').trim();
    const correctOption = ['A', 'B', 'C', 'D'].includes(String(body.correctOption || '').toUpperCase())
      ? String(body.correctOption).toUpperCase()
      : 'A';

    if (!grade || !chapter || !lesson || !questionText || !optionA || !optionB || !optionC || !optionD) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'جميع حقول السؤال والاختيارات مطلوبة');
    }

    const info = db.prepare(`
      INSERT INTO question_bank (tenant_id, grade, chapter, lesson, difficulty, question_text, option_a, option_b, option_c, option_d, correct_option)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(tenant.id, grade, chapter, lesson, difficulty, questionText, optionA, optionB, optionC, optionD, correctOption);

    const question = db.prepare('SELECT * FROM question_bank WHERE id = ?').get(info.lastInsertRowid);
    return sendJson(res, 201, { question });
  }

  const formsMatch = /^\/exams\/(\d+)\/forms$/.exec(subpath);
  if (req.method === 'POST' && formsMatch) {
    requirePermission(user, 'exams:write');
    const examId = Number(formsMatch[1]);
    const forms = generateRandomizedForms(db, {
      tenantId: tenant.id,
      examId,
      userId: user.id,
      username: user.username,
    });
    return sendJson(res, 200, { forms });
  }

  const omrMatch = /^\/exams\/(\d+)\/grade-omr$/.exec(subpath);
  if (req.method === 'POST' && omrMatch) {
    if (!['owner', 'admin', 'supervisor', 'instructor', 'assistant'].includes(user.role)) {
      requirePermission(user, 'exams:grade');
    }
    const examId = Number(omrMatch[1]);
    const body = await readJsonBody(req);
    const studentId = Number(body.studentId);
    if (!studentId) {
      throw new HttpError(400, 'INVALID_STUDENT', 'يرجى اختيار الطالب');
    }
    const graded = gradeOmrSubmission(db, {
      tenantId: tenant.id,
      examId,
      studentId,
      formCode: body.formCode || 'A',
      studentAnswers: body.studentAnswers || '',
      userId: user.id,
      username: user.username,
    });
    return sendJson(res, 200, graded);
  }

  const analyticsMatch = /^\/exams\/(\d+)\/analytics$/.exec(subpath);
  if (req.method === 'GET' && analyticsMatch) {
    requirePermission(user, 'exams:read');
    const examId = Number(analyticsMatch[1]);
    const analytics = getExamAnalytics(db, tenant.id, examId);
    return sendJson(res, 200, analytics);
  }

  return false;
}

function tenantIdOrErr(tenant) {
  return tenant.id;
}
