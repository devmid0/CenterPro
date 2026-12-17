(function () {
  const CP = window.CenterPro;
  const Mods = (window.CenterProModules = window.CenterProModules || {});

  async function load() {
    const app = window.CenterProApp;
    const res = await CP.apiFetch(app.apiBase + '/insights?branchId=' + encodeURIComponent(app.branchId()));

    const briefCard = document.getElementById('ai-weekly-brief-card');
    if (briefCard && res.weeklyBrief) {
      const b = res.weeklyBrief;
      briefCard.innerHTML =
        '<div class="card-header">' +
          '<h2 class="card-title">الملخص الأسبوعي الذكي للمدرس والإدارة</h2>' +
          '<span class="badge badge-accent ltr-num">' + Number(b.atRiskCount) + ' حالة متابعة</span>' +
        '</div>' +
        '<div style="font-size:1.05rem;font-weight:800;margin-bottom:0.6rem;">' + CP.escapeHtml(b.headline) + '</div>' +
        '<div class="stack-list">' +
          (b.actionItems || []).map((item) => '<div class="stack-item"><span>• ' + CP.escapeHtml(item) + '</span></div>').join('') +
        '</div>';
    }

    const churnTbody = document.getElementById('ai-churn-tbody');
    if (churnTbody) {
      churnTbody.innerHTML = (res.churnRisks || []).map((r) => {
        const cls = r.riskLevel === 'high' ? 'badge-danger' : r.riskLevel === 'medium' ? 'badge-warning' : 'badge-info';
        return '<tr>' +
          '<td><strong>' + CP.escapeHtml(r.fullName) + '</strong><div class="ltr-num text-muted" style="font-size:0.78rem;">' + CP.escapeHtml(r.studentCode) + '</div></td>' +
          '<td><span class="badge ' + cls + ' ltr-num">' + Number(r.riskScore) + '%</span></td>' +
          '<td>' + CP.escapeHtml(r.reasonText) + '</td>' +
          '<td>' + CP.escapeHtml(r.recommendation) + '</td>' +
        '</tr>';
      }).join('') || '<tr><td colspan="4" class="text-muted">لا توجد مؤشرات تسرب مسجلة حالياً.</td></tr>';
    }

    const missedList = document.getElementById('ai-missed-lessons-list');
    if (missedList) {
      missedList.innerHTML = (res.missedLessons || []).map((m) =>
        '<div class="stack-item">' +
          '<div><strong>' + CP.escapeHtml(m.topic || m.title) + '</strong><div class="text-muted" style="font-size:0.78rem;">' + CP.escapeHtml(m.group_name || '') + ' • ' + CP.escapeHtml(m.session_date) + '</div></div>' +
          '<span class="badge badge-danger ltr-num">' + Number(m.absent_count) + ' غياب</span>' +
        '</div>'
      ).join('') || '<div class="text-muted">نسبة حضور الدروس مستقرة بدون تعثر ملحوظ.</div>';
    }
  }

  Mods.ai_insights = { load };
})();
