(function () {
  const CP = window.CenterPro;
  const Mods = (window.CenterProModules = window.CenterProModules || {});

  let initialized = false;
  let currentOpenShift = null;

  function updateVariancePreview() {
    const counted = Number(document.getElementById('shift-counted-cash')?.value || 0);
    const expected = Number(currentOpenShift?.expected_cash || 0);
    const variance = Math.round((counted - expected) * 100) / 100;
    const varEl = document.getElementById('shift-variance-display');
    if (varEl) {
      varEl.textContent = (variance >= 0 ? '+' : '') + CP.formatEGP(variance);
      varEl.className = 'ltr-num ' + (variance < 0 ? 'text-danger' : 'text-success');
    }
  }

  function renderHrOverview(data) {
    currentOpenShift = data.openShift || null;
    const statusCard = document.getElementById('shift-status-card');
    const expDisplay = document.getElementById('shift-expected-display');
    const closeBtn = document.getElementById('shift-close-btn');
    const openBtn = document.getElementById('shift-open-btn');

    if (statusCard) {
      if (currentOpenShift) {
        statusCard.innerHTML =
          '<div class="stack-item"><span>حالة الخزنة</span><span class="badge badge-success">وردية مفتوحة #' + Number(currentOpenShift.id) + '</span></div>' +
          '<div class="stack-item"><span>رصيد البداية</span><strong class="ltr-num">' + CP.formatEGP(currentOpenShift.opening_cash) + '</strong></div>' +
          '<div class="stack-item"><span>المتوقع بالدرج حالياً</span><strong class="ltr-num">' + CP.formatEGP(currentOpenShift.expected_cash) + '</strong></div>';
      } else {
        statusCard.innerHTML = '<div class="badge badge-warning">لا توجد وردية مفتوحة حالياً — افتح وردية جديدة للبدء</div>';
      }
    }

    if (expDisplay) {
      expDisplay.textContent = CP.formatEGP(currentOpenShift ? currentOpenShift.expected_cash : 0);
    }
    if (closeBtn) closeBtn.disabled = !currentOpenShift;
    if (openBtn) openBtn.disabled = Boolean(currentOpenShift);
    updateVariancePreview();

    const staff = data.staff || [];
    const attUserSel = document.getElementById('hr-att-user');
    const payrInstSel = document.getElementById('payr-instructor-id');
    if (attUserSel) {
      attUserSel.innerHTML = staff
        .map((u) => '<option value="' + Number(u.id) + '">' + CP.escapeHtml(u.full_name + ' (' + u.roleAr + ')') + '</option>')
        .join('');
    }
    if (payrInstSel) {
      const instructors = staff.filter((u) => ['instructor', 'owner', 'admin'].includes(u.role));
      payrInstSel.innerHTML = instructors
        .map((u) => '<option value="' + Number(u.id) + '">' + CP.escapeHtml(u.full_name) + '</option>')
        .join('');
    }

    const kpiTbody = document.getElementById('hr-kpi-tbody');
    if (kpiTbody) {
      kpiTbody.innerHTML = (data.hrKpis || []).map((r) =>
        '<tr>' +
          '<td><strong>' + CP.escapeHtml(r.full_name) + '</strong></td>' +
          '<td>' + CP.escapeHtml(r.roleAr) + '</td>' +
          '<td class="ltr-num">' + Number(r.total_hours) + ' س</td>' +
          '<td class="ltr-num text-success">' + CP.formatEGP(r.total_bonus) + '</td>' +
          '<td class="ltr-num text-danger">' + CP.formatEGP(r.total_deduction) + '</td>' +
        '</tr>'
      ).join('');
    }

    const payTbody = document.getElementById('hr-payouts-tbody');
    if (payTbody) {
      payTbody.innerHTML = (data.payouts || []).map((p) =>
        '<tr>' +
          '<td><strong>' + CP.escapeHtml(p.instructor_name) + '</strong></td>' +
          '<td class="ltr-num">' + CP.escapeHtml(p.period) + '</td>' +
          '<td class="ltr-num">' + CP.formatEGP(p.gross_revenue) + '</td>' +
          '<td class="ltr-num text-success"><strong>' + CP.formatEGP(p.net_payout) + '</strong></td>' +
        '</tr>'
      ).join('') || '<tr><td colspan="4" class="text-muted">لا توجد تسويات مسجلة بعد.</td></tr>';
    }
  }

  function init() {
    if (initialized) return;
    initialized = true;

    document.getElementById('shift-counted-cash')?.addEventListener('input', updateVariancePreview);

    document.getElementById('shift-open-btn')?.addEventListener('click', async () => {
      const app = window.CenterProApp;
      try {
        await CP.apiFetch(app.apiBase + '/hr/shifts/open', {
          method: 'POST',
          body: {
            branchId: app.branchId() !== 'all' ? Number(app.branchId()) : undefined,
            openingCash: Number(document.getElementById('shift-open-cash').value || 0),
          },
        });
        CP.showToast('تم فتح الوردية بنجاح', 'success');
        await load();
      } catch (err) {
        CP.showToast(err.message || 'تعذر فتح الوردية', 'error');
      }
    });

    document.getElementById('shift-close-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!currentOpenShift) return;
      const app = window.CenterProApp;
      try {
        const res = await CP.apiFetch(app.apiBase + '/hr/shifts/' + currentOpenShift.id + '/close', {
          method: 'POST',
          body: {
            countedCash: Number(document.getElementById('shift-counted-cash').value),
            closingNotes: document.getElementById('shift-closing-notes').value.trim(),
          },
        });
        CP.showToast('تم تقفيل الوردية (الفرق: ' + CP.formatEGP(res.shift.variance) + ')', 'success');
        document.getElementById('shift-close-form').reset();
        await load();
      } catch (err) {
        CP.showToast(err.message || 'تعذر تقفيل الوردية', 'error');
      }
    });

    document.getElementById('hr-attendance-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const app = window.CenterProApp;
      try {
        await CP.apiFetch(app.apiBase + '/hr/attendance', {
          method: 'POST',
          body: {
            userId: Number(document.getElementById('hr-att-user').value),
            workDate: document.getElementById('hr-att-date').value,
            hoursWorked: Number(document.getElementById('hr-att-hours').value),
            bonus: Number(document.getElementById('hr-att-bonus').value || 0),
            deduction: Number(document.getElementById('hr-att-deduction').value || 0),
          },
        });
        CP.showToast('تم تسجيل يومية الموظف بنجاح', 'success');
        await load();
      } catch (err) {
        CP.showToast(err.message || 'تعذر تسجيل اليومية', 'error');
      }
    });

    document.getElementById('hr-payroll-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const app = window.CenterProApp;
      try {
        const res = await CP.apiFetch(app.apiBase + '/hr/payroll', {
          method: 'POST',
          body: {
            instructorId: Number(document.getElementById('payr-instructor-id').value),
            period: document.getElementById('payr-period').value.trim(),
            roomRentDeduction: Number(document.getElementById('payr-rent').value || 0),
          },
        });
        CP.showToast('تم احتساب صافي المستحقات: ' + CP.formatEGP(res.payout.net_payout), 'success');
        await load();
      } catch (err) {
        CP.showToast(err.message || 'تعذر احتساب المستحقات', 'error');
      }
    });
  }

  async function load() {
    init();
    const app = window.CenterProApp;
    const d = document.getElementById('hr-att-date');
    if (d && !d.value) d.value = new Date().toISOString().slice(0, 10);
    const p = document.getElementById('payr-period');
    if (p && !p.value) p.value = new Date().toISOString().slice(0, 7);

    const res = await CP.apiFetch(app.apiBase + '/hr/overview?branchId=' + encodeURIComponent(app.branchId()));
    renderHrOverview(res);
  }

  Mods.hr_shifts = { load };
})();
