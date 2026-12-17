(function () {
  const CP = window.CenterPro;
  const Mods = (window.CenterProModules = window.CenterProModules || {});

  let initialized = false;

  function renderInventory(data) {
    const alertsBar = document.getElementById('inv-alerts-bar');
    const lowAlerts = data.lowStockAlerts || [];
    if (alertsBar) {
      if (lowAlerts.length) {
        alertsBar.classList.remove('hidden');
        alertsBar.innerHTML = 'تنبيه إعادة الطباعة: ' +
          lowAlerts.map((b) => CP.escapeHtml(b.title) + ' (المتبقي ' + Number(b.remaining_qty) + ')').join(' • ');
      } else {
        alertsBar.classList.add('hidden');
        alertsBar.textContent = '';
      }
    }

    const issueSel = document.getElementById('issue-booklet-select');
    if (issueSel) {
      issueSel.innerHTML = (data.booklets || [])
        .map((b) => '<option value="' + Number(b.id) + '">' + CP.escapeHtml(b.title + ' — ' + CP.formatEGP(b.price) + ' (متبقي: ' + b.remaining_qty + ')') + '</option>')
        .join('');
    }

    const bkTbody = document.getElementById('booklets-tbody');
    if (bkTbody) {
      bkTbody.innerHTML = (data.booklets || []).map((b) => {
        const isLow = Number(b.remaining_qty) <= Number(b.min_alert_qty);
        return '<tr>' +
          '<td><strong>' + CP.escapeHtml(b.title) + '</strong></td>' +
          '<td>' + CP.escapeHtml(b.grade) + '</td>' +
          '<td class="ltr-num">' + CP.formatEGP(b.price) + '</td>' +
          '<td class="ltr-num"><strong>' + Number(b.remaining_qty) + '</strong> / ' + Number(b.printed_qty) + '</td>' +
          '<td class="ltr-num">' + Number(b.min_alert_qty) + '</td>' +
          '<td><span class="badge ' + (Number(b.remaining_qty) <= 0 ? 'badge-danger' : isLow ? 'badge-warning' : 'badge-success') + '">' +
            (Number(b.remaining_qty) <= 0 ? 'نفذت الكمية' : isLow ? 'قارب على النفاد' : 'متاح') +
          '</span></td>' +
        '</tr>';
      }).join('') || '<tr><td colspan="6" class="text-muted">لا توجد ملازم مسجلة.</td></tr>';
    }

    const issTbody = document.getElementById('issuances-tbody');
    if (issTbody) {
      issTbody.innerHTML = (data.issuances || []).map((i) =>
        '<tr>' +
          '<td>' + CP.escapeHtml(i.student_name) + ' <small class="ltr-num">(' + CP.escapeHtml(i.student_code) + ')</small></td>' +
          '<td>' + CP.escapeHtml(i.booklet_title) + '</td>' +
          '<td class="ltr-num">' + CP.formatEGP(i.amount) + '</td>' +
          '<td><span class="badge badge-success">مدفوع (' + CP.escapeHtml(i.receipt_number || '—') + ')</span></td>' +
          '<td class="ltr-num">' + CP.escapeHtml(String(i.issued_at || '').slice(0, 16)) + '</td>' +
        '</tr>'
      ).join('') || '<tr><td colspan="5" class="text-muted">لا توجد عمليات تسليم بعد.</td></tr>';
    }
  }

  function init() {
    if (initialized) return;
    initialized = true;

    document.getElementById('booklet-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const app = window.CenterProApp;
      try {
        await CP.apiFetch(app.apiBase + '/inventory/booklets', {
          method: 'POST',
          body: {
            branchId: app.branchId() !== 'all' ? Number(app.branchId()) : undefined,
            title: document.getElementById('bk-title').value.trim(),
            grade: document.getElementById('bk-grade').value.trim(),
            price: Number(document.getElementById('bk-price').value),
            printedQty: Number(document.getElementById('bk-printed-qty').value),
            minAlertQty: Number(document.getElementById('bk-min-alert').value),
            pdfPath: document.getElementById('bk-pdf-input').value.trim(),
          },
        });
        CP.showToast('تمت إضافة الملزمة للمخزن بنجاح', 'success');
        document.getElementById('booklet-form').reset();
        await load();
      } catch (err) {
        CP.showToast(err.message || 'تعذر حفظ الملزمة', 'error');
      }
    });

    document.getElementById('booklet-issue-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const app = window.CenterProApp;
      try {
        const res = await CP.apiFetch(app.apiBase + '/inventory/issue', {
          method: 'POST',
          slug: app.slug,
          allowOfflineQueue: true,
          body: {
            bookletId: Number(document.getElementById('issue-booklet-select').value),
            studentIdentifier: document.getElementById('issue-student-input').value.trim(),
            payNow: Boolean(document.getElementById('issue-pay-now').checked),
          },
        });
        if (!res.offlineQueued) {
          CP.showToast('تم تسليم الملزمة للطالب بنجاح', 'success');
          document.getElementById('issue-student-input').value = '';
          await load();
        }
      } catch (err) {
        CP.showToast(err.message || 'تعذر تسليم الملزمة', 'error');
      }
    });
  }

  async function load() {
    init();
    const app = window.CenterProApp;
    const res = await CP.apiFetch(app.apiBase + '/inventory?branchId=' + encodeURIComponent(app.branchId()));
    renderInventory(res);
  }

  Mods.inventory = { load };
})();
