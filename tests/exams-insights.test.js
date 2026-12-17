import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp, TestClient } from './helper.js';

test('Randomized A/B/C exam forms preserve exact answer keys, OMR grading calculates weak lessons, and AI insights work', async () => {
  const ctx = await startTestApp();
  try {
    const client = new TestClient(ctx.baseUrl);
    await client.loginStaff('altafawok', 'instructor', '123456');

    const examsRes = await client.request('/api/t/altafawok/exams');
    assert.equal(examsRes.status, 200);
    const exam = examsRes.data.exams[0];

    // 1. Regenerate forms A, B, C
    const formsRes = await client.request(`/api/t/altafawok/exams/${exam.id}/forms`, {
      method: 'POST',
      body: {},
    });
    assert.equal(formsRes.status, 200);
    const { A, B, C } = formsRes.data.forms;
    assert.ok(A && B && C);
    assert.equal(A.questions.length, B.questions.length);
    assert.equal(B.questions.length, C.questions.length);

    // Verify each form's answerKey matches each question's correctOption AND option text from bank!
    const bankById = new Map(examsRes.data.questionBank.map((q) => [q.id, q]));
    for (const form of [A, B, C]) {
      let computedKey = '';
      for (const q of form.questions) {
        computedKey += q.correctOption;
        const orig = bankById.get(q.questionId);
        const origCorrectText = orig[`option_${orig.correct_option.toLowerCase()}`];
        assert.equal(q.options[q.correctOption], origCorrectText);
      }
      assert.equal(form.answerKey, computedKey);
    }

    // 2. Grade a student on Form B with 100% of Form B's answer key -> must get full score!
    const stuRes = await client.request('/api/t/altafawok/students');
    const stu5 = stuRes.data.students.find((s) => s.student_code === 'STU-1005');

    const perfectB = await client.request(`/api/t/altafawok/exams/${exam.id}/grade-omr`, {
      method: 'POST',
      body: {
        studentId: stu5.id,
        formCode: 'B',
        studentAnswers: B.answerKey,
      },
    });
    assert.equal(perfectB.status, 200);
    assert.equal(perfectB.data.result.percentage, 100);
    assert.equal(perfectB.data.wrongIndices.length, 0);

    // Grade STU-1006 with all wrong answers on Form C
    const stu6 = stuRes.data.students.find((s) => s.student_code === 'STU-1006');
    const wrongForC = C.answerKey
      .split('')
      .map((ch) => (ch === 'A' ? 'B' : 'A'))
      .join('');
    const zeroC = await client.request(`/api/t/altafawok/exams/${exam.id}/grade-omr`, {
      method: 'POST',
      body: {
        studentId: stu6.id,
        formCode: 'C',
        studentAnswers: wrongForC,
      },
    });
    assert.equal(zeroC.status, 200);
    assert.equal(zeroC.data.result.score, 0);

    const analytics = await client.request(`/api/t/altafawok/exams/${exam.id}/analytics`);
    assert.equal(analytics.status, 200);
    assert.ok(analytics.data.leaderboard.length >= 4);
    assert.ok(analytics.data.leaderboard[0].score >= analytics.data.leaderboard[1].score);
    assert.ok(analytics.data.weakLessons.length >= 1);

    // 3. AI Churn Prediction & Weekly Brief
    const insightsRes = await client.request('/api/t/altafawok/insights');
    assert.equal(insightsRes.status, 200);
    assert.ok(insightsRes.data.churnRisks.length > 0);
    const stu3Risk = insightsRes.data.churnRisks.find((r) => r.studentCode === 'STU-1003');
    assert.ok(stu3Risk);
    assert.ok(stu3Risk.riskScore >= 70);
    assert.ok(insightsRes.data.weeklyBrief.actionItems.length >= 2);

    // 4. Regression: POST /exams filters questionIds strictly to current tenant's question_bank
    const validQId = examsRes.data.questionBank[0].id;
    const otherTenantQ = ctx.db.prepare(`
      INSERT INTO question_bank (tenant_id, grade, chapter, lesson, difficulty, question_text, option_a, option_b, option_c, option_d, correct_option)
      SELECT t.id, '3 ثانوي', 'فصل', 'درس', 'easy', 'سؤال مستأجر آخر', 'أ', 'ب', 'ج', 'د', 'A'
      FROM tenants t WHERE t.slug = 'mr-ahmed' LIMIT 1
    `).run().lastInsertRowid;

    const createExamRes = await client.request('/api/t/altafawok/exams', {
      method: 'POST',
      body: {
        title: 'امتحان فلترة الأسئلة',
        grade: '3 ثانوي',
        answerKey: 'ABCD',
        questionIds: [validQId, Number(otherTenantQ), 999999],
      },
    });
    assert.equal(createExamRes.status, 201);
    assert.deepEqual(JSON.parse(createExamRes.data.exam.question_ids_json), [validQId]);
  } finally {
    await ctx.cleanup();
  }
});
