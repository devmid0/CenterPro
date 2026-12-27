(function () {
  const CP = window.CenterPro;
  const Mods = (window.CenterProModules = window.CenterProModules || {});

  let initialized = false;
  let cachedStudents = [];
  let currentPage = 1;
  let totalPages = 1;
  let currentViewedCard = null;
  let totalStudents = 0;

  function statusBadge(status) {
    if (status === 'active') return '<span class="badge badge-success">منتظم</span>';
    if (status === 'exempt') return '<span class="badge badge-info">منحة / إعفاء</span>';
    if (status === 'suspended') return '<span class="badge badge-warning">موقوف</span>';
    return '<span class="badge badge-danger">منقطع</span>';
  }

  function cardStatusBadge(s) {
    const cs = s.card_status || 'unpaid';
    const cnt = Number(s.card_print_count || 0);
    if (cs === 'printed') {
      return '<span class="badge badge-success">تم الطباعة</span>' +
        (cnt > 0 ? ' <small class="text-muted ltr-num">(' + cnt + 'x)</small>' : '');
    }
    if (cs === 'queued') {
      return '<span class="badge badge-primary">في قائمة الطباعة</span>';
    }
    return '<span class="badge badge-neutral">لم يطبع</span>';
  }

  function populateGroupSelects(groups) {
    const filterSel = document.getElementById('stu-group-filter');
    const formSel = document.getElementById('stu-group-id');
    const trSel = document.getElementById('transfer-to-group');
    if (filterSel) {
      const prev = filterSel.value;
      filterSel.innerHTML = '<option value="all">كل المجموعات</option>' +
        groups.map((g) => '<option value="' + Number(g.id) + '">' + CP.escapeHtml(g.name) + '</option>').join('');
      if (prev) filterSel.value = prev;
    }
    const opts = groups.map((g) => '<option value="' + Number(g.id) + '">' + CP.escapeHtml(g.name) + ' (' + CP.escapeHtml(g.grade) + ')</option>').join('');
    if (formSel) formSel.innerHTML = opts;
    if (trSel) trSel.innerHTML = opts;
  }

  function renderPagination() {
    const infoEl = document.getElementById('stu-page-info');
    const prevBtn = document.getElementById('stu-prev-page-btn');
    const nextBtn = document.getElementById('stu-next-page-btn');
    if (infoEl) {
      infoEl.textContent = 'صفحة ' + currentPage + ' من ' + totalPages + ' (إجمالي ' + totalStudents + ' طالب)';
    }
    if (prevBtn) prevBtn.disabled = currentPage <= 1;
    if (nextBtn) nextBtn.disabled = currentPage >= totalPages;
  }

  function renderTable() {
    const tbody = document.getElementById('stu-table-body');
    if (!tbody) return;
    if (!cachedStudents.length) {
      tbody.innerHTML = '<tr><td colspan="8" class="text-muted">لا يوجد طلاب مطابقون للبحث حالياً.</td></tr>';
      return;
    }

    tbody.innerHTML = cachedStudents.map((s) => {
      const balance = Number(s.unpaid_balance || 0);
      const isExempt = s.status === 'exempt';
      const finBadge = isExempt
        ? '<span class="badge badge-info">معفى من الرسوم</span>'
        : (balance > 0
            ? '<span class="badge badge-danger ltr-num">عليه ' + CP.formatEGP(balance) + '</span>'
            : '<span class="badge badge-neutral">خالص</span>');
      const isQueued = s.card_status === 'queued';

      return '<tr>' +
        '<td class="ltr-num"><strong>' + CP.escapeHtml(s.student_code) + '</strong>' +
          (s.permanent_barcode ? '<div class="text-muted" style="font-size:0.74rem;">' + CP.escapeHtml(s.permanent_barcode) + '</div>' : '') +
        '</td>' +
        '<td><strong>' + CP.escapeHtml(s.full_name) + '</strong><div class="text-muted" style="font-size:0.78rem;">' + CP.escapeHtml(s.branch_name || '') + '</div></td>' +
        '<td>' + CP.escapeHtml(s.grade) + '<div class="text-muted" style="font-size:0.78rem;">' + CP.escapeHtml(s.track || '') + '</div></td>' +
        '<td>' + CP.escapeHtml(s.group_name || '—') + '</td>' +
        '<td class="ltr-num">' + CP.escapeHtml(s.phone) + '<div class="text-muted" style="font-size:0.78rem;">ولي الأمر: ' + CP.escapeHtml(s.father_phone) + '</div></td>' +
        '<td>' + statusBadge(s.status) + ' ' + finBadge + '</td>' +
        '<td>' + cardStatusBadge(s) + '</td>' +
        '<td><div style="display:flex;gap:0.35rem;flex-wrap:wrap;">' +
          '<button type="button" class="btn btn-soft btn-sm" data-stu-card="' + Number(s.id) + '">كارنيه QR</button>' +
          (isQueued
            ? '<button type="button" class="btn btn-secondary btn-sm" data-stu-card-queue-open="1">في القائمة</button>'
            : '<button type="button" class="btn btn-secondary btn-sm" data-stu-queue-add="' + Number(s.id) + '">أضف للطباعة</button>') +
          '<button type="button" class="btn btn-secondary btn-sm" data-stu-edit="' + Number(s.id) + '">تعديل</button>' +
          '<button type="button" class="btn btn-secondary btn-sm" data-stu-transfer="' + Number(s.id) + '">نقل</button>' +
          '<button type="button" class="btn btn-ghost btn-sm text-danger" data-stu-revoke-portal="' + Number(s.id) + '" title="إلغاء جلسة بوابة الطالب">تصفير البوابة</button>' +
        '</div></td>' +
      '</tr>';
    }).join('');

    tbody.querySelectorAll('[data-stu-edit]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const stu = cachedStudents.find((x) => Number(x.id) === Number(btn.getAttribute('data-stu-edit')));
        if (stu) openEditModal(stu);
      });
    });

    tbody.querySelectorAll('[data-stu-transfer]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const stuId = Number(btn.getAttribute('data-stu-transfer'));
        document.getElementById('transfer-student-id').value = String(stuId);
        document.getElementById('transfer-reason').value = '';
        window.CenterProApp.openModal('stu-transfer-modal');
      });
    });

    tbody.querySelectorAll('[data-stu-card]').forEach((btn) => {
      btn.addEventListener('click', () => openIdCardModal(Number(btn.getAttribute('data-stu-card'))));
    });

    tbody.querySelectorAll('[data-stu-queue-add]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const sid = Number(btn.getAttribute('data-stu-queue-add'));
        if (Mods.cards?.addStudentToQueue) {
          await Mods.cards.addStudentToQueue(sid, { collectPayment: true });
        }
      });
    });

    tbody.querySelectorAll('[data-stu-card-queue-open]').forEach((btn) => {
      btn.addEventListener('click', () => {
        Mods.cards?.openQueueModal?.();
      });
    });

    tbody.querySelectorAll('[data-stu-revoke-portal]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const sid = Number(btn.getAttribute('data-stu-revoke-portal'));
        const app = window.CenterProApp;
        try {
          await CP.apiFetch(app.apiBase + '/students/' + sid + '/revoke-portal', {
            method: 'POST',
            body: {},
          });
          CP.showToast('تم إنهاء جميع جلسات بوابة الطالب بنجاح', 'success');
        } catch (err) {
          CP.showToast(err.message || 'تعذر إلغاء جلسة البوابة', 'error');
        }
      });
    });
  }

  function openAddModal() {
    document.getElementById('stu-modal-title').textContent = 'إضافة طالب جديد';
    document.getElementById('stu-id').value = '';
    document.getElementById('stu-form').reset();
    document.getElementById('stu-status').value = 'active';
    window.CenterProApp.openModal('stu-modal');
  }

  function openEditModal(stu) {
    document.getElementById('stu-modal-title').textContent = 'تعديل بيانات الطالب: ' + stu.full_name;
    document.getElementById('stu-id').value = String(stu.id);
    document.getElementById('stu-full-name').value = stu.full_name || '';
    document.getElementById('stu-grade').value = stu.grade || '';
    document.getElementById('stu-track').value = stu.track || 'عام';
    document.getElementById('stu-school').value = stu.school || '';
    if (stu.group_id) document.getElementById('stu-group-id').value = String(stu.group_id);
    document.getElementById('stu-status').value = stu.status || 'active';
    document.getElementById('stu-phone').value = stu.phone || '';
    document.getElementById('stu-father-phone').value = stu.father_phone || '';
    document.getElementById('stu-mother-phone').value = stu.mother_phone || '';
    document.getElementById('stu-address').value = stu.address || '';
    document.getElementById('stu-notes').value = stu.notes || '';
    window.CenterProApp.openModal('stu-modal');
  }

  async function openIdCardModal(studentId) {
    const app = window.CenterProApp;
    try {
      const res = await CP.apiFetch(app.apiBase + '/students/' + studentId + '/card');
      const s = res.student;
      const barcodeVal = res.permanentBarcode || res.barcodeValue || s.student_code;
      document.getElementById('id-card-center-name').textContent = res.centerName;
      document.getElementById('id-card-student-info').innerHTML =
        '<div style="font-weight:900;font-size:1rem;">' + CP.escapeHtml(s.full_name) + '</div>' +
        '<div class="text-muted" style="font-size:0.82rem;">' + CP.escapeHtml(s.grade) + ' — ' + CP.escapeHtml(s.group_name || '') + '</div>' +
        '<div class="ltr-num" style="font-size:0.82rem;font-weight:700;">' +
          CP.escapeHtml(s.student_code) + ' • ' + CP.escapeHtml(barcodeVal) + ' • ' + CP.escapeHtml(s.branch_name || '') +
        '</div>';
      document.getElementById('id-card-qr-svg').innerHTML = CP.renderQrSvg(res.qrPayload);
      document.getElementById('id-card-barcode-svg').innerHTML = CP.renderCode128Svg
        ? CP.renderCode128Svg(barcodeVal)
        : CP.renderBarcodeSvg(barcodeVal);
      currentViewedCard = {
        ...s,
        centerName: res.centerName,
        permanentBarcode: barcodeVal,
        barcodeValue: barcodeVal,
        qrPayload: res.qrPayload,
      };
      app.openModal('id-card-modal');
    } catch (err) {
      CP.showToast(err.message || 'تعذر تحميل بيانات الكارنيه', 'error');
    }
  }

  function init() {
    if (initialized) return;
    initialized = true;

    Mods.cards?.init?.();

    const addBtn = document.getElementById('stu-add-btn');
    if (addBtn) addBtn.addEventListener('click', openAddModal);

    document.getElementById('id-card-download-pdf-btn')?.addEventListener('click', async () => {
      if (!currentViewedCard || !CP.CardExporter?.exportCardsPdf) return;
      const app = window.CenterProApp;
      try {
        await CP.CardExporter.exportCardsPdf({
          cards: [currentViewedCard],
          centerName: currentViewedCard.centerName || app.tenant?.brandName || 'سنتر برو',
          slug: app.slug || 'center',
          primaryColor: app.tenant?.primaryColor || '#0f766e',
          layout: 'pvc',
          singleCard: true,
        });
        CP.showToast('تم تحميل كارت الطالب PDF جاهز للمطبعة', 'success');
      } catch (err) {
        CP.showToast(err.message || 'تعذر تحميل الكارت PDF', 'error');
      }
    });

    let searchTimer = null;
    const searchEl = document.getElementById('stu-search-input');
    const statusEl = document.getElementById('stu-status-filter');
    const payStatusEl = document.getElementById('stu-payment-filter');
    const cardStatusEl = document.getElementById('stu-card-status-filter');
    const groupEl = document.getElementById('stu-group-filter');

    const resetAndLoad = () => {
      currentPage = 1;
      load();
    };

    if (searchEl) {
      searchEl.addEventListener('input', () => {
        clearTimeout(searchTimer);
        searchTimer = setTimeout(resetAndLoad, 220);
      });
    }
    if (statusEl) statusEl.addEventListener('change', resetAndLoad);
    if (payStatusEl) payStatusEl.addEventListener('change', resetAndLoad);
    if (cardStatusEl) cardStatusEl.addEventListener('change', resetAndLoad);
    if (groupEl) groupEl.addEventListener('change', resetAndLoad);

    document.getElementById('stu-prev-page-btn')?.addEventListener('click', () => {
      if (currentPage > 1) {
        currentPage -= 1;
        load();
      }
    });
    document.getElementById('stu-next-page-btn')?.addEventListener('click', () => {
      if (currentPage < totalPages) {
        currentPage += 1;
        load();
      }
    });

    const stuForm = document.getElementById('stu-form');
    if (stuForm) {
      stuForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const app = window.CenterProApp;
        const id = document.getElementById('stu-id').value;
        const payload = {
          fullName: document.getElementById('stu-full-name').value.trim(),
          grade: document.getElementById('stu-grade').value.trim(),
          track: document.getElementById('stu-track').value,
          school: document.getElementById('stu-school').value.trim(),
          groupId: Number(document.getElementById('stu-group-id').value),
          status: document.getElementById('stu-status').value,
          phone: document.getElementById('stu-phone').value.trim(),
          fatherPhone: document.getElementById('stu-father-phone').value.trim(),
          motherPhone: document.getElementById('stu-mother-phone').value.trim(),
          address: document.getElementById('stu-address').value.trim(),
          notes: document.getElementById('stu-notes').value.trim(),
        };
        try {
          if (id) {
            await CP.apiFetch(app.apiBase + '/students/' + id, { method: 'PUT', body: payload });
            CP.showToast('تم تحديث بيانات الطالب بنجاح', 'success');
          } else {
            await CP.apiFetch(app.apiBase + '/students', { method: 'POST', body: payload });
            CP.showToast('تم تسجيل الطالب الجديد بنجاح', 'success');
          }
          app.closeModal('stu-modal');
          await load();
        } catch (err) {
          CP.showToast(err.message || 'تعذر حفظ بيانات الطالب', 'error');
        }
      });
    }

    const trBtn = document.getElementById('transfer-submit-btn');
    if (trBtn) {
      trBtn.addEventListener('click', async () => {
        const app = window.CenterProApp;
        const studentId = document.getElementById('transfer-student-id').value;
        const toGroupId = Number(document.getElementById('transfer-to-group').value);
        const reason = document.getElementById('transfer-reason').value.trim();
        try {
          await CP.apiFetch(app.apiBase + '/students/' + studentId + '/transfer', {
            method: 'POST',
            body: { toGroupId, reason },
          });
          CP.showToast('تم نقل الطالب للمجموعة الجديدة بنجاح', 'success');
          app.closeModal('stu-transfer-modal');
          await load();
        } catch (err) {
          CP.showToast(err.message || 'تعذر نقل الطالب', 'error');
        }
      });
    }

    const printCardBtn = document.getElementById('id-card-print-btn');
    if (printCardBtn) {
      printCardBtn.addEventListener('click', () => window.CenterProApp.printTarget('print-id-card'));
    }
  }

  async function load() {
    init();
    const app = window.CenterProApp;
    populateGroupSelects(app.groups || []);
    const search = encodeURIComponent(document.getElementById('stu-search-input')?.value.trim() || '');
    const status = encodeURIComponent(document.getElementById('stu-status-filter')?.value || 'all');
    const paymentStatus = encodeURIComponent(document.getElementById('stu-payment-filter')?.value || 'all');
    const cardStatus = encodeURIComponent(document.getElementById('stu-card-status-filter')?.value || 'all');
    const groupId = encodeURIComponent(document.getElementById('stu-group-filter')?.value || 'all');
    const branchId = encodeURIComponent(app.branchId());
    const res = await CP.apiFetch(
      app.apiBase +
      '/students?page=' + currentPage +
      '&limit=50' +
      '&search=' + search +
      '&status=' + status +
      '&paymentStatus=' + paymentStatus +
      '&cardStatus=' + cardStatus +
      '&groupId=' + groupId +
      '&branchId=' + branchId
    );
    cachedStudents = res.students || [];
    currentPage = Number(res.pagination?.page || 1);
    totalPages = Number(res.pagination?.totalPages || 1);
    totalStudents = Number(res.pagination?.total || cachedStudents.length);
    renderTable();
    renderPagination();
    Mods.cards?.refreshQueueBadge?.();
  }

  Mods.students = { load };
})();
