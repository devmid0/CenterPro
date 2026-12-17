(function () {
  const CP = window.CenterPro;
  const Mods = (window.CenterProModules = window.CenterProModules || {});

  let initialized = false;
  let cachedExams = [];
  let omrChoices = [];

  function renderOmrGrid(questionCount) {
    const grid = document.getElementById('omr-bubbles-grid');
    if (!grid) return;
    const count = Math.max(1, questionCount || 5);
    omrChoices = new Array(count).fill('A');
    grid.innerHTML = Array.from({ length: count }).map((_, idx) => {
      return '<div class="omr-row" data-q-idx="' + idx + '">' +
        '<span class="omr-q-num ltr-num">Q' + (idx + 1) + '</span>' +
        '<div class="omr-options">' +
          ['A', 'B', 'C', 'D'].map((opt) =>
            '<button type="button" class="omr-bubble ' + (opt === 'A' ? 'is-selected' : '') + '" data-q="' + idx + '" data-opt="' + opt + '">' + opt + '</button>'
          ).join('') +
        '</div>' +
      '</div>';
    }).join('');

    grid.querySelectorAll('.omr-bubble').forEach((btn) => {
      btn.addEventListener('click', () => {
        const q = Number(btn.getAttribute('data-q'));
        const opt = btn.getAttribute('data-opt');
        omrChoices[q] = opt;
        grid.querySelectorAll('.omr-bubble[data-q="' + q + '"]').forEach((b) => {
          b.classList.toggle('is-selected', b.getAttribute('data-opt') === opt);
        });
      });
    });
  }

  function renderFormsPreview(formsObj) {
    const container = document.getElementById('exam-forms-preview');
    if (!container) return;
    const codes = ['A', 'B', 'C'].filter((c) => formsObj && formsObj[c]);
    if (!codes.length) {
      container.innerHTML = '<div class="text-muted">اضغط "توليد نماذج A / B / C" لإنشاء 3 نماذج بترتيب عشوائي للأسئلة والاختيارات.</div>';
      return;
    }
    container.innerHTML = codes.map((code) => {
      const f = formsObj[code];
      return '<div class="exam-form-sheet">' +
        '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:0.65rem;">' +
          '<strong>نموذج ' + CP.escapeHtml(code) + '</strong>' +
          '<span class="badge badge-primary ltr-num">Key: ' + CP.escapeHtml(f.answerKey) + '</span>' +
        '</div>' +
        '<div class="stack-list">' +
          (f.questions || []).map((q) =>
            '<div style="font-size:0.84rem;border-bottom:1px solid var(--border-subtle);padding-bottom:0.4rem;">' +
              '<div><strong>' + Number(q.num) + '. ' + CP.escapeHtml(q.questionText) + '</strong></div>' +
              '<div class="ltr-num" style="font-size:0.78rem;color:var(--text-muted);">' +
                'A) ' + CP.escapeHtml(q.options.A) + ' | B) ' + CP.escapeHtml(q.options.B) + ' | C) ' + CP.escapeHtml(q.options.C) + ' | D) ' + CP.escapeHtml(q.options.D) +
              '</div>' +
            '</div>'
          ).join('') +
        '</div>' +
      '</div>';
    }).join('');
  }

  async function loadSelectedExamAnalytics() {
    const app = window.CenterProApp;
    const examId = Number(document.getElementById('exam-select')?.value || 0);
    if (!examId) return;

    const exam = cachedExams.find((x) => Number(x.id) === examId);
    let forms = {};
    try {
      forms = exam?.forms_json ? JSON.parse(exam.forms_json) : {};
    } catch {
      forms = {};
    }
    renderFormsPreview(forms);
    const keyLen = String(forms.A?.answerKey || exam?.answer_key || 'ABCDE').length;
    renderOmrGrid(keyLen);

    const analytics = await CP.apiFetch(app.apiBase + '/exams/' + examId + '/analytics');
    const lbTbody = document.getElementById('exam-leaderboard-tbody');
    if (lbTbody) {
      lbTbody.innerHTML = (analytics.leaderboard || []).map((r, i) =>
        '<tr>' +
          '<td class="ltr-num"><strong>#' + (i + 1) + '</strong></td>' +
          '<td>' + CP.escapeHtml(r.student_name) + ' <small class="ltr-num">(' + CP.escapeHtml(r.student_code) + ')</small></td>' +
          '<td class="ltr-num">' + CP.escapeHtml(r.form_code) + '</td>' +
          '<td class="ltr-num">' + Number(r.score) + ' / ' + Number(r.max_score) + '</td>' +
          '<td class="ltr-num"><span class="badge ' + (Number(r.percentage) >= 60 ? 'badge-success' : 'badge-danger') + '">' + Number(r.percentage) + '%</span></td>' +
        '</tr>'
      ).join('') || '<tr><td colspan="5" class="text-muted">لا توجد نتائج مصححة لهذا الامتحان بعد.</td></tr>';
    }

    const weakList = document.getElementById('exam-weak-lessons-list');
    if (weakList) {
      weakList.innerHTML = (analytics.weakLessons || []).map((w) =>
        '<div class="stack-item">' +
          '<div><strong>' + CP.escapeHtml(w.lesson) + '</strong><div class="text-muted" style="font-size:0.78rem;">' + CP.escapeHtml(w.chapter) + '</div></div>' +
          '<span class="badge badge-danger ltr-num">نسبة الخطأ: ' + Number(w.errorRate) + '% (' + Number(w.mistakes) + '/' + Number(w.attempts) + ')</span>' +
        '</div>'
      ).join('') || '<div class="text-muted">لا توجد دروس ذات نسبة أخطاء مرتفعة حتى الآن.</div>';
    }
  }

  function init() {
    if (initialized) return;
    initialized = true;

    document.getElementById('exam-select')?.addEventListener('change', loadSelectedExamAnalytics);

    document.getElementById('exam-create-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const app = window.CenterProApp;
      try {
        const res = await CP.apiFetch(app.apiBase + '/exams', {
          method: 'POST',
          body: {
            title: document.getElementById('exam-title').value.trim(),
            examType: document.getElementById('exam-type').value,
            grade: document.getElementById('exam-grade').value.trim(),
            maxScore: Number(document.getElementById('exam-max-score').value),
            examDate: document.getElementById('exam-date').value,
            answerKey: document.getElementById('exam-answer-key').value.trim(),
          },
        });
        CP.showToast('تم إنشاء الامتحان بنجاح', 'success');
        document.getElementById('exam-create-form').reset();
        await load();
        if (res.exam?.id) {
          document.getElementById('exam-select').value = String(res.exam.id);
          await loadSelectedExamAnalytics();
        }
      } catch (err) {
        CP.showToast(err.message || 'تعذر حفظ الامتحان', 'error');
      }
    });

    document.getElementById('qbank-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const app = window.CenterProApp;
      try {
        await CP.apiFetch(app.apiBase + '/exams/qbank', {
          method: 'POST',
          body: {
            grade: document.getElementById('qb-grade').value.trim(),
            chapter: document.getElementById('qb-chapter').value.trim(),
            lesson: document.getElementById('qb-lesson').value.trim(),
            difficulty: document.getElementById('qb-difficulty').value,
            questionText: document.getElementById('qb-text').value.trim(),
            optionA: document.getElementById('qb-opt-a').value.trim(),
            optionB: document.getElementById('qb-opt-b').value.trim(),
            optionC: document.getElementById('qb-opt-c').value.trim(),
            optionD: document.getElementById('qb-opt-d').value.trim(),
            correctOption: document.getElementById('qb-correct').value,
          },
        });
        CP.showToast('تمت إضافة السؤال لبنك الأسئلة', 'success');
        document.getElementById('qbank-form').reset();
        await load();
      } catch (err) {
        CP.showToast(err.message || 'تعذر إضافة السؤال', 'error');
      }
    });

    document.getElementById('exam-gen-forms-btn')?.addEventListener('click', async () => {
      const app = window.CenterProApp;
      const examId = Number(document.getElementById('exam-select')?.value || 0);
      if (!examId) return;
      try {
        const res = await CP.apiFetch(app.apiBase + '/exams/' + examId + '/forms', { method: 'POST', body: {} });
        renderFormsPreview(res.forms);
        CP.showToast('تم توليد نماذج A / B / C وحفظ مفاتيح التصحيح', 'success');
        await load();
      } catch (err) {
        CP.showToast(err.message || 'تعذر توليد النماذج', 'error');
      }
    });

    document.getElementById('omr-grade-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const app = window.CenterProApp;
      const examId = Number(document.getElementById('exam-select')?.value || 0);
      const studentId = Number(document.getElementById('omr-student-select')?.value || 0);
      const formCode = document.getElementById('omr-form-code')?.value || 'A';
      if (!examId || !studentId) return;
      try {
        const res = await CP.apiFetch(app.apiBase + '/exams/' + examId + '/grade-omr', {
          method: 'POST',
          body: { studentId, formCode, studentAnswers: omrChoices.join('') },
        });
        CP.showToast('تم التصحيح: ' + res.result.score + ' / ' + res.result.max_score + ' (' + res.result.percentage + '%)', 'success');
        await loadSelectedExamAnalytics();
      } catch (err) {
        CP.showToast(err.message || 'تعذر تصحيح الورقة', 'error');
      }
    });
  }

  async function load() {
    init();
    const app = window.CenterProApp;
    const examDate = document.getElementById('exam-date');
    if (examDate && !examDate.value) examDate.value = new Date().toISOString().slice(0, 10);

    const [examsRes, stuRes] = await Promise.all([
      CP.apiFetch(app.apiBase + '/exams'),
      app.effectiveModules.students ? CP.apiFetch(app.apiBase + '/students') : Promise.resolve({ students: [] }),
    ]);

    cachedExams = examsRes.exams || [];
    const examSel = document.getElementById('exam-select');
    if (examSel) {
      const prev = examSel.value;
      examSel.innerHTML = cachedExams
        .map((ex) => '<option value="' + Number(ex.id) + '">' + CP.escapeHtml(ex.title + ' — ' + ex.grade) + '</option>')
        .join('') || '<option value="">لا توجد امتحانات</option>';
      if (prev && cachedExams.some((x) => String(x.id) === prev)) examSel.value = prev;
    }

    const stuSel = document.getElementById('omr-student-select');
    if (stuSel) {
      stuSel.innerHTML = (stuRes.students || [])
        .map((s) => '<option value="' + Number(s.id) + '">' + CP.escapeHtml(s.student_code + ' — ' + s.full_name) + '</option>')
        .join('');
    }

    const qbList = document.getElementById('qbank-list');
    if (qbList) {
      qbList.innerHTML = (examsRes.questionBank || []).slice(0, 8).map((q) =>
        '<div class="stack-item">' +
          '<div><strong>' + CP.escapeHtml(q.question_text) + '</strong><div class="text-muted" style="font-size:0.78rem;">' + CP.escapeHtml(q.grade + ' • ' + q.chapter + ' • ' + q.lesson) + '</div></div>' +
          '<span class="badge badge-primary ltr-num">' + CP.escapeHtml(q.correct_option) + '</span>' +
        '</div>'
      ).join('') || '<div class="text-muted">بنك الأسئلة فارغ حالياً.</div>';
    }

    await loadSelectedExamAnalytics();
  }

  Mods.exams = { load };
})();
