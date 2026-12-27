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
          '<td><strong>' + CP.escapeHtml(u.full_name) + '</strong>' +
            (Number(u.is_active) === 0 ? ' <span class="badge badge-danger">معطل</span>' : '') +
          '</td>' +
          '<td class="ltr-num">' + CP.escapeHtml(u.username) + '</td>' +
          '<td><span class="badge badge-primary">' + CP.escapeHtml(u.roleAr) + '</span></td>' +
          '<td>' + CP.escapeHtml(u.branch_name || 'كل الفروع') + '</td>' +
          '<td class="ltr-num">' + CP.escapeHtml(u.payout_mode) + ' (' + Number(u.payout_value) + ')' +
            ' <button type="button" class="btn btn-ghost btn-sm text-danger" data-sec-revoke="' + Number(u.id) + '" style="margin-inline-start:0.4rem;">إنهاء الجلسات</button>' +
          '</td>' +
        '</tr>'
      ).join('');

      usersTbody.querySelectorAll('[data-sec-revoke]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const uid = Number(btn.getAttribute('data-sec-revoke'));
          try {
            await CP.apiFetch(app.apiBase + '/security/users/' + uid + '/revoke-sessions', {
              method: 'POST',
              body: {},
            });
            CP.showToast('تم إنهاء كافة جلسات المستخدم بنجاح', 'success');
            await load();
          } catch (err) {
            CP.showToast(err.message || 'تعذر إنهاء الجلسات', 'error');
          }
        });
      });
    }

    const backupsList = document.getElementById('sec-backups-list');
    if (backupsList) {
      backupsList.innerHTML = (data.backups || []).slice(0, 6).map((b) =>
        '<div class="stack-item">' +
          '<span class="ltr-num" style="font-size:0.82rem;">' + CP.escapeHtml(b.filename) + '</span>' +
          '<span class="badge badge-neutral ltr-num">' + Math.max(1, Math.round(Number(b.sizeBytes) / 1024)) + ' KB</span>' +
        '</div>'
      ).join('') || '<div class="text-muted">لم يتم إنشاء نسخ احتياطية محلية بعد — يمكنك تحميل نسخة JSON في أي وقت.</div>';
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

    document.getElementById('sec-backup-download-btn')?.addEventListener('click', async () => {
      const app = window.CenterProApp;
      try {
        const data = await CP.apiFetch(app.apiBase + '/security/backup/download');
        const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'centerpro-' + app.slug + '-backup-' + new Date().toISOString().slice(0, 10) + '.json';
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        CP.showToast('تم تحميل النسخة الاحتياطية الكاملة بنجاح', 'success');
      } catch (err) {
        CP.showToast(err.message || 'تعذر تحميل النسخة الاحتياطية', 'error');
      }
    });

    document.getElementById('sec-restore-btn')?.addEventListener('click', async () => {
      const app = window.CenterProApp;
      const fileInput = document.getElementById('sec-restore-file-input');
      const file = fileInput?.files?.[0];
      if (!file) {
        CP.showToast('يرجى اختيار ملف نسخة احتياطية (.json) أولاً', 'warning');
        return;
      }
      try {
        const text = await file.text();
        const parsed = JSON.parse(text);
        if (!parsed || parsed.format !== 'centerpro-tenant-backup-v1' || !parsed.tables) {
          CP.showToast('صيغة ملف الاستعادة غير صالحة', 'error');
          return;
        }
        const res = await CP.apiFetch(app.apiBase + '/security/restore', {
          method: 'POST',
          body: parsed,
        });
        fileInput.value = '';
        CP.showToast(
          'تمت الاستعادة بنجاح (' + Number(res.restoredCounts?.students || 0) + ' طالب)',
          'success'
        );
        await app.refreshBootstrap();
      } catch (err) {
        CP.showToast(err.message || 'تعذر استعادة النسخة الاحتياطية', 'error');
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
