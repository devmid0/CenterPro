import crypto from 'node:crypto';
import { appendAuditLog } from '../security/audit.js';
import { HttpError } from '../security/rbac.js';

function shuffleArray(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

const LETTERS = ['A', 'B', 'C', 'D'];

export function generateRandomizedForms(db, { tenantId, examId, userId, username }) {
  const exam = db.prepare('SELECT * FROM exams WHERE id = ? AND tenant_id = ?').get(examId, tenantId);
  if (!exam) {
    throw new HttpError(404, 'EXAM_NOT_FOUND', 'الامتحان غير موجود');
  }

  let qIds = [];
  try {
    qIds = JSON.parse(exam.question_ids_json || '[]');
  } catch {
    qIds = [];
  }

  let bankQuestions = [];
  if (Array.isArray(qIds) && qIds.length > 0) {
    const placeholders = qIds.map(() => '?').join(',');
    bankQuestions = db.prepare(`
      SELECT * FROM question_bank WHERE tenant_id = ? AND id IN (${placeholders})
    `).all(tenantId, ...qIds);
  } else {
    const keyLen = String(exam.answer_key || '').trim().length || 10;
    bankQuestions = db.prepare(`
      SELECT * FROM question_bank WHERE tenant_id = ? AND grade = ? ORDER BY id ASC LIMIT ?
    `).all(tenantId, exam.grade, keyLen);
  }

  const baseItems = bankQuestions.length > 0
    ? bankQuestions.map((q, idx) => ({
        index: idx,
        questionId: q.id,
        chapter: q.chapter,
        lesson: q.lesson,
        questionText: q.question_text,
        options: { A: q.option_a, B: q.option_b, C: q.option_c, D: q.option_d },
        correctOption: String(q.correct_option || 'A').toUpperCase(),
      }))
    : String(exam.answer_key || 'ABCD')
        .toUpperCase()
        .replace(/[^ABCD]/g, '')
        .split('')
        .map((ans, idx) => ({
          index: idx,
          questionId: null,
          chapter: 'عام',
          lesson: `درس ${idx + 1}`,
          questionText: `سؤال رقم ${idx + 1} — ${exam.title}`,
          options: { A: 'الاختيار أ', B: 'الاختيار ب', C: 'الاختيار ج', D: 'الاختيار د' },
          correctOption: ans,
        }));

  if (baseItems.length === 0) {
    throw new HttpError(400, 'NO_QUESTIONS', 'لا توجد أسئلة أو مفتاح إجابة لتوليد النماذج');
  }

  const forms = {};
  for (const formCode of ['A', 'B', 'C']) {
    const orderedItems = formCode === 'A' ? [...baseItems] : shuffleArray(baseItems);
    const renderedQuestions = [];
    let formAnswerKey = '';

    for (let i = 0; i < orderedItems.length; i++) {
      const item = orderedItems[i];
      const perm = formCode === 'A' ? [...LETTERS] : shuffleArray(LETTERS);
      const mappedOptions = {};
      let newCorrect = 'A';
      for (let pos = 0; pos < 4; pos++) {
        const targetLetter = LETTERS[pos];
        const sourceLetter = perm[pos];
        mappedOptions[targetLetter] = item.options[sourceLetter];
        if (sourceLetter === item.correctOption) {
          newCorrect = targetLetter;
        }
      }
      formAnswerKey += newCorrect;
      renderedQuestions.push({
        num: i + 1,
        questionId: item.questionId,
        chapter: item.chapter,
        lesson: item.lesson,
        questionText: item.questionText,
        options: mappedOptions,
        correctOption: newCorrect,
      });
    }

    forms[formCode] = {
      formCode,
      answerKey: formAnswerKey,
      questions: renderedQuestions,
    };
  }

  const storedQuestionIds = baseItems.map((x) => x.questionId).filter(Boolean);
  db.prepare(`
    UPDATE exams SET forms_json = ?, question_ids_json = ?, answer_key = ? WHERE id = ? AND tenant_id = ?
  `).run(JSON.stringify(forms), JSON.stringify(storedQuestionIds), forms.A.answerKey, exam.id, tenantId);

  appendAuditLog(db, {
    tenantId,
    userId,
    username,
    action: 'EXAM_FORMS_GENERATED',
    entity: 'exams',
    entityId: exam.id,
    details: { forms: ['A', 'B', 'C'], questionCount: baseItems.length },
  });

  return forms;
}

export function gradeOmrSubmission(db, {
  tenantId,
  examId,
  studentId,
  formCode = 'A',
  studentAnswers,
  userId,
  username,
}) {
  const exam = db.prepare('SELECT * FROM exams WHERE id = ? AND tenant_id = ?').get(examId, tenantId);
  if (!exam) {
    throw new HttpError(404, 'EXAM_NOT_FOUND', 'الامتحان غير موجود');
  }
  const student = db.prepare('SELECT * FROM students WHERE id = ? AND tenant_id = ?').get(studentId, tenantId);
  if (!student) {
    throw new HttpError(404, 'STUDENT_NOT_FOUND', 'الطالب غير موجود');
  }

  const normalizedForm = ['A', 'B', 'C'].includes(String(formCode).toUpperCase()) ? String(formCode).toUpperCase() : 'A';
  let forms = {};
  try {
    forms = JSON.parse(exam.forms_json || '{}');
  } catch {
    forms = {};
  }

  const answerKey = String(forms[normalizedForm]?.answerKey || exam.answer_key || '')
    .toUpperCase()
    .replace(/[^ABCD]/g, '');

  if (!answerKey) {
    throw new HttpError(400, 'MISSING_ANSWER_KEY', 'مفتاح الإجابة غير محدد لهذا الامتحان');
  }

  const answers = String(studentAnswers || '')
    .toUpperCase()
    .replace(/[^ABCD\- ]/g, '');

  let correctCount = 0;
  const wrongIndices = [];
  for (let i = 0; i < answerKey.length; i++) {
    const stuAns = answers[i] || '-';
    if (stuAns === answerKey[i]) {
      correctCount += 1;
    } else {
      wrongIndices.push(i);
    }
  }

  const maxScore = Number(exam.max_score || answerKey.length);
  const ratio = correctCount / answerKey.length;
  const score = Math.round(ratio * maxScore * 100) / 100;
  const percentage = Math.round(ratio * 10000) / 100;

  db.prepare(`
    INSERT INTO exam_results (tenant_id, exam_id, student_id, form_code, student_answers, score, max_score, percentage, wrong_indices_json, graded_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
    ON CONFLICT(tenant_id, exam_id, student_id) DO UPDATE SET
      form_code = excluded.form_code,
      student_answers = excluded.student_answers,
      score = excluded.score,
      max_score = excluded.max_score,
      percentage = excluded.percentage,
      wrong_indices_json = excluded.wrong_indices_json,
      graded_at = datetime('now')
  `).run(
    tenantId,
    exam.id,
    student.id,
    normalizedForm,
    answers,
    score,
    maxScore,
    percentage,
    JSON.stringify(wrongIndices)
  );

  const result = db.prepare(`
    SELECT er.*, s.full_name AS student_name, s.student_code
    FROM exam_results er
    JOIN students s ON s.id = er.student_id
    WHERE er.tenant_id = ? AND er.exam_id = ? AND er.student_id = ?
  `).get(tenantId, exam.id, student.id);

  appendAuditLog(db, {
    tenantId,
    userId,
    username,
    action: 'EXAM_OMR_GRADED',
    entity: 'exam_results',
    entityId: result.id,
    details: { examId: exam.id, studentId: student.id, formCode: normalizedForm, score, percentage },
  });

  return {
    result,
    correctCount,
    totalQuestions: answerKey.length,
    wrongIndices,
  };
}

export function getExamAnalytics(db, tenantId, examId) {
  const exam = db.prepare('SELECT * FROM exams WHERE id = ? AND tenant_id = ?').get(examId, tenantId);
  if (!exam) {
    throw new HttpError(404, 'EXAM_NOT_FOUND', 'الامتحان غير موجود');
  }

  const leaderboard = db.prepare(`
    SELECT er.*, s.full_name AS student_name, s.student_code, g.name AS group_name
    FROM exam_results er
    JOIN students s ON s.id = er.student_id
    LEFT JOIN groups g ON g.id = s.group_id
    WHERE er.tenant_id = ? AND er.exam_id = ?
    ORDER BY er.score DESC, er.percentage DESC, er.id ASC
  `).all(tenantId, exam.id);

  let forms = {};
  try {
    forms = JSON.parse(exam.forms_json || '{}');
  } catch {
    forms = {};
  }

  let qIds = [];
  try {
    qIds = JSON.parse(exam.question_ids_json || '[]');
  } catch {
    qIds = [];
  }

  let bankMap = new Map();
  if (Array.isArray(qIds) && qIds.length > 0) {
    const placeholders = qIds.map(() => '?').join(',');
    const rows = db.prepare(`SELECT * FROM question_bank WHERE tenant_id = ? AND id IN (${placeholders})`).all(tenantId, ...qIds);
    for (const r of rows) bankMap.set(r.id, r);
  } else {
    const rows = db.prepare('SELECT * FROM question_bank WHERE tenant_id = ? AND grade = ? ORDER BY id ASC').all(tenantId, exam.grade);
    rows.forEach((r) => bankMap.set(r.id, r));
  }
  const fallbackBankList = [...bankMap.values()];

  const lessonStats = new Map();
  for (const row of leaderboard) {
    let wrongIndices = [];
    try {
      wrongIndices = JSON.parse(row.wrong_indices_json || '[]');
    } catch {
      wrongIndices = [];
    }
    const formQuestions = forms[row.form_code]?.questions || [];
    const totalQ = formQuestions.length || String(exam.answer_key || '').length || 1;
    const wrongSet = new Set(wrongIndices);

    for (let idx = 0; idx < totalQ; idx++) {
      let lesson = `درس ${idx + 1}`;
      let chapter = 'عام';
      if (formQuestions[idx]?.lesson) {
        lesson = formQuestions[idx].lesson;
        chapter = formQuestions[idx].chapter || 'عام';
      } else if (fallbackBankList[idx]) {
        lesson = fallbackBankList[idx].lesson;
        chapter = fallbackBankList[idx].chapter;
      }
      const key = `${chapter}::${lesson}`;
      if (!lessonStats.has(key)) {
        lessonStats.set(key, { chapter, lesson, attempts: 0, mistakes: 0 });
      }
      const entry = lessonStats.get(key);
      entry.attempts += 1;
      if (wrongSet.has(idx)) {
        entry.mistakes += 1;
      }
    }
  }

  const weakLessons = [...lessonStats.values()]
    .map((item) => ({
      ...item,
      errorRate: item.attempts > 0 ? Math.round((item.mistakes / item.attempts) * 1000) / 10 : 0,
    }))
    .filter((item) => item.mistakes > 0)
    .sort((a, b) => b.errorRate - a.errorRate || b.mistakes - a.mistakes);

  return {
    exam,
    leaderboard,
    weakLessons,
  };
}
