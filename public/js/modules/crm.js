(function () {
  const CP = window.CenterPro;
  const Mods = (window.CenterProModules = window.CenterProModules || {});

  let initialized = false;
  let cachedTemplates = [];

  function renderCrm(data) {
    cachedTemplates = data.templates || [];
    const grpSel = document.getElementById('crm-bc-group');
    if (grpSel) {
      grpSel.innerHTML = (data.groups || [])
        .map((g) => '<option value="' + Number(g.id) + '">' + CP.escapeHtml(g.name) + '</option>')
        .join('');
    }

    const tplSel = document.getElementById('crm-bc-template');
    if (tplSel) {
      tplSel.innerHTML = '<option value="">اختر قالباً جاهزاً...</option>' +
        cachedTemplates.map((t) => '<option value="' + Number(t.id) + '">' + CP.escapeHtml(t.title) + '</option>').join('');
    }

    const tplList = document.getElementById('crm-templates-list');
    if (tplList) {
      tplList.innerHTML = cachedTemplates.map((t) =>
        '<div class="stack-item">' +
          '<div><strong>' + CP.escapeHtml(t.title) + '</strong><div class="text-muted" style="font-size:0.8rem;">' + CP.escapeHtml(t.body) + '</div></div>' +
          '<button type="button" class="btn btn-soft btn-sm" data-use-tpl="' + Number(t.id) + '">استخدام</button>' +
        '</div>'
      ).join('');
      tplList.querySelectorAll('[data-use-tpl]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const tpl = cachedTemplates.find((x) => Number(x.id) === Number(btn.getAttribute('data-use-tpl')));
          if (tpl) document.getElementById('crm-bc-body').value = tpl.body;
        });
      });
    }

    const ticketsTbody = document.getElementById('crm-tickets-tbody');
    if (ticketsTbody) {
      const statusBadge = {
        open: '<span class="badge badge-danger">مفتوحة</span>',
        in_progress: '<span class="badge badge-warning">قيد المتابعة</span>',
        resolved: '<span class="badge badge-success">تم الحل</span>',
      };
      ticketsTbody.innerHTML = (data.tickets || []).map((t) =>
        '<tr>' +
          '<td><strong>' + CP.escapeHtml(t.student_name) + '</strong><div class="ltr-num text-muted" style="font-size:0.78rem;">' + CP.escapeHtml(t.father_phone) + '</div></td>' +
          '<td>' + CP.escapeHtml(t.subject) + '</td>' +
          '<td><span class="badge badge-neutral">' + CP.escapeHtml(t.priority) + '</span></td>' +
          '<td>' + (statusBadge[t.status] || CP.escapeHtml(t.status)) + '</td>' +
          '<td>' +
            (t.status !== 'resolved'
              ? '<button type="button" class="btn btn-soft btn-sm" data-resolve-ticket="' + Number(t.id) + '">إغلاق التذكرة</button>'
              : '<span class="text-muted">مغلقة</span>') +
          '</td>' +
        '</tr>'
      ).join('') || '<tr><td colspan="5" class="text-muted">لا توجد تذاكر متابعة حالياً.</td></tr>';

      ticketsTbody.querySelectorAll('[data-resolve-ticket]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const app = window.CenterProApp;
          try {
            await CP.apiFetch(app.apiBase + '/crm/tickets/' + btn.getAttribute('data-resolve-ticket'), {
              method: 'PUT',
              body: { status: 'resolved' },
            });
            CP.showToast('تم إغلاق التذكرة', 'success');
            await load();
          } catch (err) {
            CP.showToast(err.message || 'تعذر تحديث التذكرة', 'error');
          }
        });
      });
    }
  }

  function init() {
    if (initialized) return;
    initialized = true;

    document.getElementById('crm-bc-template')?.addEventListener('change', (e) => {
      const tpl = cachedTemplates.find((x) => Number(x.id) === Number(e.target.value));
      if (tpl) document.getElementById('crm-bc-body').value = tpl.body;
    });

    document.getElementById('crm-broadcast-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const app = window.CenterProApp;
      try {
        const res = await CP.apiFetch(app.apiBase + '/crm/broadcast', {
          method: 'POST',
          body: {
            groupId: Number(document.getElementById('crm-bc-group').value),
            messageBody: document.getElementById('crm-bc-body').value.trim(),
          },
        });
        const preview = document.getElementById('crm-wa-links-preview');
        const links = res.links || [];
        preview.innerHTML = links.map((l) =>
          '<div class="stack-item">' +
            '<div><strong>' + CP.escapeHtml(l.studentName) + '</strong> <small class="ltr-num">(' + CP.escapeHtml(l.phone) + ')</small></div>' +
            '<a href="' + CP.escapeHtml(l.waUrl) + '" target="_blank" rel="noopener" class="btn btn-primary btn-sm">إرسال واتساب</a>' +
          '</div>'
        ).join('') || '<div class="text-muted">لا يوجد طلاب نشطون في هذه المجموعة.</div>';
        CP.showToast('تم تجهيز ' + links.length + ' رابط واتساب جاهز للإرسال', 'success');
      } catch (err) {
        CP.showToast(err.message || 'تعذر تجهيز الرسائل', 'error');
      }
    });
  }

  async function load() {
    init();
    const app = window.CenterProApp;
    const res = await CP.apiFetch(app.apiBase + '/crm/overview');
    renderCrm(res);
  }

  Mods.crm = { load };
})();
