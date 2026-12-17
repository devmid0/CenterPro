(function () {
  const CP = window.CenterPro;
  const Mods = (window.CenterProModules = window.CenterProModules || {});

  let initialized = false;

  function renderSecurityOverview(data) {
    const app = window.CenterProApp;
    const brSel = document.getElementById('sec-u-branch');
    if (brSel) {
      brSel.innerHTML = (app.branches || [])
        .map((b) => '<option value="' + Number(b.id) + '">' + CP.escapeHtml(b.name) + '</option>')
        .join('');
    }

    const usersTbody = document.getElementById('sec-users-tbody');
    if (usersTbody) {
      usersTbody.innerHTML = (data.users || []).map((u) =>
        '<tr>' +
          '<td><strong>' + CP.escapeHtml(u.full_name) + '</strong></td>' +
          '<td class="ltr-num">' + CP.escapeHtml(u.username) + '</td>' +
          '<td><span class="badge badge-primary">' + CP.escapeHtml(u.roleAr) + '</span></td>' +
          '<td>' + CP.escapeHtml(u.branch_name || 'كل الفروع') + '</td>' +
          '<td class="ltr-num">' + CP.escapeHtml(u.payout_mode) + ' (' + Number(u.payout_value) + ')</td>' +
        '</tr>'
      ).join('');
    }

    const backupsList = document.getElementById('sec-backups-list');
    if (backupsList) {
      backupsList.innerHTML = (data.backups || []).slice(0, 6).map((b) =>
        '<div class="stack-item">' +
          '<span class="ltr-num" style="font-size:0.82rem;">' + CP.escapeHtml(b.filename) + '</span>' +
          '<span class="badge badge-neutral ltr-num">' + Math.max(1, Math.round(Number(b.sizeBytes) / 1024)) + ' KB</span>' +
        '</div>'
      ).join('') || '<div class="text-muted">لم يتم إنشاء نسخ احتياطية بعد.</div>';
    }

    const auditTbody = document.getElementById('sec-audit-tbody');
    if (auditTbody) {
      auditTbody.innerHTML = (data.auditLogs || []).map((a) =>
        '<tr>' +
          '<td class="ltr-num" style="font-size:0.78rem;">' + CP.escapeHtml(String(a.created_at || '').slice(0, 19)) + '</td>' +
          '<td class="ltr-num">' + CP.escapeHtml(a.username) + '</td>' +
          '<td><span class="badge badge-neutral ltr-num">' + CP.escapeHtml(a.action) + '</span></td>' +
          '<td class="ltr-num" style="font-size:0.78rem;">' + CP.escapeHtml(a.entity + '#' + a.entity_id + ' ' + a.details_json) + '</td>' +
        '</tr>'
      ).join('');
    }
  }

  function init() {
    if (initialized) return;
    initialized = true;

    document.getElementById('sec-user-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const app = window.CenterProApp;
      try {
        await CP.apiFetch(app.apiBase + '/security/users', {
          method: 'POST',
          body: {
            fullName: document.getElementById('sec-u-name').value.trim(),
            username: document.getElementById('sec-u-username').value.trim(),
            role: document.getElementById('sec-u-role').value,
            branchId: document.getElementById('sec-u-branch').value ? Number(document.getElementById('sec-u-branch').value) : null,
            password: document.getElementById('sec-u-pass').value,
            payoutMode: document.getElementById('sec-u-payout-mode').value,
            payoutValue: Number(document.getElementById('sec-u-payout-val').value || 0),
          },
        });
        CP.showToast('تمت إضافة عضو الفريق بنجاح', 'success');
        document.getElementById('sec-user-form').reset();
        await load();
      } catch (err) {
        CP.showToast(err.message || 'تعذر إضافة المستخدم', 'error');
      }
    });

    document.getElementById('sec-backup-btn')?.addEventListener('click', async () => {
      const app = window.CenterProApp;
      try {
        const res = await CP.apiFetch(app.apiBase + '/security/backup', { method: 'POST', body: {} });
        CP.showToast('تم إنشاء النسخة الاحتياطية: ' + res.backup.filename, 'success');
        await load();
      } catch (err) {
        CP.showToast(err.message || 'تعذر إنشاء النسخة الاحتياطية', 'error');
      }
    });

    document.getElementById('sec-export-csv-btn')?.addEventListener('click', () => {
      const app = window.CenterProApp;
      const entity = document.getElementById('sec-export-entity')?.value || 'students';
      window.location.href = app.apiBase + '/security/export?entity=' + encodeURIComponent(entity);
    });
  }

  async function load() {
    init();
    const app = window.CenterProApp;
    const res = await CP.apiFetch(app.apiBase + '/security/overview');
    renderSecurityOverview(res);
  }

  Mods.security_offline = { load };
})();
