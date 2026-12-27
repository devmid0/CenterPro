(function () {
  const CP = window.CenterPro;
  const Mods = (window.CenterProModules = window.CenterProModules || {});

  let initialized = false;
  let allInvoices = [];
  let allStudents = [];
  let currentPage = 1;
  let totalPages = 1;
  let totalPayments = 0;

  function switchTab(tabName) {
    document.querySelectorAll('[data-bill-tab]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.getAttribute('data-bill-tab') === tabName);
    });
    ['payments', 'invoices', 'expenses', 'aging'].forEach((name) => {
      document.getElementById('bill-panel-' + name)?.classList.toggle('hidden', name !== tabName);
    });
  }

  function renderStudentDropdowns(searchTerm = '') {
    const q = String(searchTerm || '').trim().toLowerCase();
    const filtered = q
      ? allStudents.filter((s) =>
          String(s.full_name || '').toLowerCase().includes(q) ||
          String(s.student_code || '').toLowerCase().includes(q) ||
          String(s.permanent_barcode || '').toLowerCase().includes(q) ||
          String(s.phone || '').includes(q)
        )
      : allStudents;

    const payStuSel = document.getElementById('pay-student-select');
    if (payStuSel) {
      const prev = payStuSel.value;
      payStuSel.innerHTML = filtered.length
        ? filtered.map((s) => '<option value="' + Number(s.id) + '">' + CP.escapeHtml(s.student_code + ' — ' + s.full_name) + '</option>').join('')
        : '<option value="">لا يوجد طالب مطابق</option>';
      if (prev && filtered.some((s) => String(s.id) === prev)) {
        payStuSel.value = prev;
      }
      syncInvoiceSelectForStudent();
    }

    const invStuSel = document.getElementById('inv-student-select');
    if (invStuSel && !q) {
      const prev = invStuSel.value;
      invStuSel.innerHTML = allStudents
        .map((s) => '<option value="' + Number(s.id) + '">' + CP.escapeHtml(s.student_code + ' — ' + s.full_name) + '</option>')
        .join('');
      if (prev && allStudents.some((s) => String(s.id) === prev)) {
        invStuSel.value = prev;
      }
    }
  }

  function syncInvoiceSelectForStudent() {
    const stuId = Number(document.getElementById('pay-student-select')?.value || 0);
    const invSel = document.getElementById('pay-invoice-select');
    if (!invSel) return;
    const unpaid = allInvoices.filter((i) => Number(i.student_id) === stuId && i.status !== 'paid');
    invSel.innerHTML = '<option value="">دفعة عامة / بدون فاتورة محددة</option>' +
      unpaid.map((i) => {
        const rem = Number(i.amount) - Number(i.paid_amount);
        return '<option value="' + Number(i.id) + '">' + CP.escapeHtml(i.title) + ' (متبقي: ' + CP.formatEGP(rem) + ')</option>';
      }).join('');
  }

  async function openReceiptModal(paymentId) {
    const app = window.CenterProApp;
    try {
      const res = await CP.apiFetch(app.apiBase + '/billing/payments/' + paymentId + '/receipt');
      const r = res.receipt;
      const body = document.getElementById('receipt-80mm-body');
      body.innerHTML =
        '<div style="text-align:center;font-weight:900;font-size:1rem;">' + CP.escapeHtml(r.centerName) + '</div>' +
        '<div style="text-align:center;font-size:0.78rem;">' + CP.escapeHtml(r.branchName) + ' • ' + CP.escapeHtml(r.whatsapp || '') + '</div>' +
        '<div class="receipt-divider"></div>' +
        '<div><strong>رقم الإيصال:</strong> <span class="receipt-num ltr-num">' + CP.escapeHtml(r.receiptNumber) + '</span></div>' +
        '<div><strong>التاريخ:</strong> <span class="ltr-num">' + CP.escapeHtml(String(r.paidAt || '').slice(0, 16)) + '</span></div>' +
        '<div><strong>الطالب:</strong> ' + CP.escapeHtml(r.studentName) + ' (<span class="ltr-num">' + CP.escapeHtml(r.studentCode) + '</span>)</div>' +
        '<div><strong>الصف / المجموعة:</strong> ' + CP.escapeHtml(r.grade) + ' — ' + CP.escapeHtml(r.groupName) + '</div>' +
        '<div class="receipt-divider"></div>' +
        '<div style="display:flex;justify-content:space-between;font-weight:900;font-size:0.98rem;">' +
          '<span>المبلغ المدفوع</span>' +
          '<span class="ltr-num">' + CP.formatEGP(r.amount) + '</span>' +
        '</div>' +
        '<div><strong>الطريقة:</strong> ' + CP.escapeHtml(r.method) + '</div>' +
        (r.notes ? '<div><strong>ملاحظات:</strong> ' + CP.escapeHtml(r.notes) + '</div>' : '') +
        '<div class="receipt-divider"></div>' +
        '<div style="text-align:center;font-size:0.75rem;">المستلم: ' + CP.escapeHtml(r.collectorName) + ' — شكراً لتعاونكم</div>';
      app.openModal('receipt-print-modal');
    } catch (err) {
      CP.showToast(err.message || 'تعذر تحميل بيانات الإيصال', 'error');
    }
  }

  function renderPagination() {
    const infoEl = document.getElementById('bill-page-info');
    const prevBtn = document.getElementById('bill-prev-page-btn');
    const nextBtn = document.getElementById('bill-next-page-btn');
    if (infoEl) {
      infoEl.textContent = 'صفحة ' + currentPage + ' من ' + totalPages + ' (' + totalPayments + ' إيصال)';
    }
    if (prevBtn) prevBtn.disabled = currentPage <= 1;
    if (nextBtn) nextBtn.disabled = currentPage >= totalPages;
  }

  function renderBilling(data) {
    const kpiRow = document.getElementById('bill-kpi-row');
    if (kpiRow) {
      const k = data.kpis || {};
      kpiRow.innerHTML =
        '<div class="kpi-card"><span class="kpi-label">إجمالي التحصيل</span><strong class="kpi-value ltr-num">' + CP.formatEGP(k.totalRevenue) + '</strong></div>' +
        '<div class="kpi-card"><span class="kpi-label">إجمالي المصروفات</span><strong class="kpi-value ltr-num">' + CP.formatEGP(k.totalExpenses) + '</strong></div>' +
        '<div class="kpi-card"><span class="kpi-label">صافي الدخل</span><strong class="kpi-value ltr-num">' + CP.formatEGP(k.netBalance) + '</strong></div>' +
        '<div class="kpi-card"><span class="kpi-label">المتأخرات المستحقة</span><strong class="kpi-value text-danger ltr-num">' + CP.formatEGP(k.totalOverdue) + '</strong></div>';
    }

    const payTbody = document.getElementById('bill-payments-tbody');
    if (payTbody) {
      payTbody.innerHTML = (data.payments || []).map((p) =>
        '<tr>' +
          '<td class="ltr-num"><strong>' + CP.escapeHtml(p.receipt_number) + '</strong></td>' +
          '<td>' + CP.escapeHtml(p.student_name) + ' <small class="ltr-num">(' + CP.escapeHtml(p.student_code) + ')</small></td>' +
          '<td class="ltr-num"><strong>' + CP.formatEGP(p.amount) + '</strong></td>' +
          '<td>' + CP.escapeHtml(p.method) + '</td>' +
          '<td class="ltr-num">' + CP.escapeHtml(String(p.paid_at || '').slice(0, 16)) + '</td>' +
          '<td><button type="button" class="btn btn-soft btn-sm" data-open-receipt="' + Number(p.id) + '">معاينة / طباعة 80mm</button></td>' +
        '</tr>'
      ).join('') || '<tr><td colspan="6" class="text-muted">لا توجد مدفوعات مسجلة.</td></tr>';

      payTbody.querySelectorAll('[data-open-receipt]').forEach((btn) => {
        btn.addEventListener('click', () => openReceiptModal(Number(btn.getAttribute('data-open-receipt'))));
      });
    }

    const invTbody = document.getElementById('bill-invoices-tbody');
    if (invTbody) {
      invTbody.innerHTML = (data.invoices || []).map((i) => {
        const rem = Number(i.amount) - Number(i.paid_amount);
        const cls = i.status === 'paid' ? 'badge-success' : i.status === 'partial' ? 'badge-warning' : 'badge-danger';
        const lbl = i.status === 'paid' ? 'مسددة' : i.status === 'partial' ? 'جزئية' : 'غير مسددة';
        return '<tr>' +
          '<td>' + CP.escapeHtml(i.student_name) + '</td>' +
          '<td>' + CP.escapeHtml(i.title) + '</td>' +
          '<td class="ltr-num">' + CP.formatEGP(i.amount) + '</td>' +
          '<td class="ltr-num">' + CP.formatEGP(i.paid_amount) + '</td>' +
          '<td class="ltr-num">' + CP.formatEGP(rem) + '</td>' +
          '<td class="ltr-num">' + CP.escapeHtml(i.due_date) + '</td>' +
          '<td><span class="badge ' + cls + '">' + lbl + '</span></td>' +
        '</tr>';
      }).join('') || '<tr><td colspan="7" class="text-muted">لا توجد فواتير.</td></tr>';
    }

    const expTbody = document.getElementById('bill-expenses-tbody');
    if (expTbody) {
      expTbody.innerHTML = (data.expenses || []).map((e) =>
        '<tr>' +
          '<td>' + CP.escapeHtml(e.category) + '</td>' +
          '<td>' + CP.escapeHtml(e.description) + '</td>' +
          '<td class="ltr-num">' + CP.formatEGP(e.amount) + '</td>' +
          '<td class="ltr-num">' + CP.escapeHtml(e.expense_date) + '</td>' +
        '</tr>'
      ).join('') || '<tr><td colspan="4" class="text-muted">لا توجد مصروفات مسجلة.</td></tr>';
    }

    const agingTbody = document.getElementById('bill-aging-tbody');
    if (agingTbody) {
      agingTbody.innerHTML = (data.aging || []).map((a) => {
        const wa = String(a.father_phone || '').replace(/\D+/g, '');
        const waUrl = 'https://wa.me/' + (wa.startsWith('0') ? '2' + wa : wa) + '?text=' +
          encodeURIComponent('ولي أمر الطالب ' + a.student_name + '، يوجد مستحقات بقيمة ' + Number(a.overdue_amount) + ' ج.م بالسنتر.');
        return '<tr>' +
          '<td><strong>' + CP.escapeHtml(a.student_name) + '</strong> <small class="ltr-num">(' + CP.escapeHtml(a.student_code) + ')</small></td>' +
          '<td>' + CP.escapeHtml(a.group_name || '—') + '</td>' +
          '<td class="ltr-num text-danger"><strong>' + CP.formatEGP(a.overdue_amount) + '</strong></td>' +
          '<td class="ltr-num">' + Math.max(0, Number(a.max_days_late || 0)) + ' يوم</td>' +
          '<td><a href="' + waUrl + '" target="_blank" rel="noopener" class="btn btn-soft btn-sm">تذكير واتساب</a></td>' +
        '</tr>';
      }).join('') || '<tr><td colspan="5" class="text-muted">لا توجد متأخرات مستحقة حالياً.</td></tr>';
    }
  }

  function init() {
    if (initialized) return;
    initialized = true;

    document.querySelectorAll('[data-bill-tab]').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.getAttribute('data-bill-tab')));
    });

    document.getElementById('pay-student-search')?.addEventListener('input', (e) => {
      renderStudentDropdowns(e.target.value);
    });

    document.getElementById('bill-prev-page-btn')?.addEventListener('click', () => {
      if (currentPage > 1) {
        currentPage -= 1;
        load();
      }
    });

    document.getElementById('bill-next-page-btn')?.addEventListener('click', () => {
      if (currentPage < totalPages) {
        currentPage += 1;
        load();
      }
    });

    document.getElementById('pay-student-select')?.addEventListener('change', syncInvoiceSelectForStudent);
    document.getElementById('receipt-print-btn')?.addEventListener('click', () => window.CenterProApp.printTarget('print-receipt'));

    document.getElementById('pay-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const app = window.CenterProApp;
      const studentId = Number(document.getElementById('pay-student-select').value);
      if (!studentId) {
        CP.showToast('يرجى اختيار طالب صحيح', 'error');
        return;
      }
      try {
        const res = await CP.apiFetch(app.apiBase + '/billing/payments', {
          method: 'POST',
          slug: app.slug,
          allowOfflineQueue: true,
          body: {
            studentId,
            invoiceId: document.getElementById('pay-invoice-select').value ? Number(document.getElementById('pay-invoice-select').value) : null,
            amount: Number(document.getElementById('pay-amount').value),
            method: document.getElementById('pay-method').value,
          },
        });
        if (!res.offlineQueued) {
          CP.showToast('تم التحصيل وإصدار الإيصال ' + res.payment.receipt_number, 'success');
          document.getElementById('pay-amount').value = '';
          currentPage = 1;
          await load();
        }
      } catch (err) {
        CP.showToast(err.message || 'تعذر تحصيل المبلغ', 'error');
      }
    });

    document.getElementById('inv-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const app = window.CenterProApp;
      try {
        await CP.apiFetch(app.apiBase + '/billing/invoices', {
          method: 'POST',
          body: {
            studentId: Number(document.getElementById('inv-student-select').value),
            planType: document.getElementById('inv-plan-select').value,
            title: document.getElementById('inv-title').value.trim(),
            amount: Number(document.getElementById('inv-amount').value),
            dueDate: document.getElementById('inv-due-date').value,
          },
        });
        CP.showToast('تم إنشاء الفاتورة بنجاح', 'success');
        document.getElementById('inv-form').reset();
        await load();
      } catch (err) {
        CP.showToast(err.message || 'تعذر إنشاء الفاتورة', 'error');
      }
    });

    document.getElementById('exp-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const app = window.CenterProApp;
      try {
        await CP.apiFetch(app.apiBase + '/billing/expenses', {
          method: 'POST',
          body: {
            branchId: app.branchId() !== 'all' ? Number(app.branchId()) : undefined,
            category: document.getElementById('exp-category').value,
            description: document.getElementById('exp-desc').value.trim(),
            amount: Number(document.getElementById('exp-amount').value),
            expenseDate: document.getElementById('exp-date').value,
          },
        });
        CP.showToast('تم تسجيل المصروف بنجاح', 'success');
        document.getElementById('exp-form').reset();
        await load();
      } catch (err) {
        CP.showToast(err.message || 'تعذر حفظ المصروف', 'error');
      }
    });
  }

  async function load() {
    init();
    const app = window.CenterProApp;
    const today = new Date().toISOString().slice(0, 10);
    const invDate = document.getElementById('inv-due-date');
    const expDate = document.getElementById('exp-date');
    if (invDate && !invDate.value) invDate.value = today;
    if (expDate && !expDate.value) expDate.value = today;

    const [billRes, stuRes] = await Promise.all([
      CP.apiFetch(app.apiBase + '/billing/overview?page=' + currentPage + '&limit=50&branchId=' + encodeURIComponent(app.branchId())),
      app.effectiveModules.students
        ? CP.apiFetch(app.apiBase + '/students?limit=all&branchId=' + encodeURIComponent(app.branchId()))
        : Promise.resolve({ students: [] }),
    ]);

    allInvoices = billRes.invoices || [];
    allStudents = stuRes.students || [];
    currentPage = Number(billRes.pagination?.page || 1);
    totalPages = Number(billRes.pagination?.totalPages || 1);
    totalPayments = Number(billRes.pagination?.totals?.payments ?? billRes.pagination?.total ?? (billRes.payments || []).length);

    const searchVal = document.getElementById('pay-student-search')?.value || '';
    renderStudentDropdowns(searchVal);
    renderBilling(billRes);
    renderPagination();
  }

  Mods.billing = { load };
})();
