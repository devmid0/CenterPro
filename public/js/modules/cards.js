(function () {
  const CP = window.CenterPro;
  const Mods = (window.CenterProModules = window.CenterProModules || {});

  let initialized = false;
  let currentQueue = [];
  let searchTimer = null;

  function updateBadges(count) {
    const num = Number(count || 0);
    const badge = document.getElementById('cards-queue-count-badge');
    const label = document.getElementById('cards-queue-count-label');
    if (badge) badge.textContent = String(num);
    if (label) label.textContent = String(num);
  }

  function buildCr80CardHtml(card, centerName) {
    const barcodeVal = card.permanent_barcode || card.barcodeValue || card.student_code;
    const qrPayload = card.qrPayload || ((window.CenterProApp?.slug || 'centerpro') + ':' + barcodeVal);
    return (
      '<article class="cards-a4-card">' +
        '<div class="id-card-banner">' +
          '<span>' + CP.escapeHtml(centerName || card.centerName || 'سنتر برو') + '</span>' +
          '<span class="badge badge-neutral ltr-num">ID CARD</span>' +
        '</div>' +
        '<div class="id-card-content">' +
          '<div class="id-card-student-meta">' +
            '<div style="font-weight:900;font-size:0.88rem;">' + CP.escapeHtml(card.full_name) + '</div>' +
            '<div class="text-muted" style="font-size:0.74rem;">' + CP.escapeHtml(card.grade) + ' — ' + CP.escapeHtml(card.group_name || '') + '</div>' +
            '<div class="ltr-num" style="font-size:0.72rem;font-weight:700;">' +
              CP.escapeHtml(card.student_code) + ' • ' + CP.escapeHtml(barcodeVal) +
            '</div>' +
          '</div>' +
          '<div class="id-card-codes">' +
            '<div class="id-card-qr-box" style="width:58px;height:58px;">' + CP.renderQrSvg(qrPayload) + '</div>' +
            '<div class="id-card-barcode-box" style="min-height:44px;">' + CP.renderCode128Svg(barcodeVal) + '</div>' +
          '</div>' +
        '</div>' +
      '</article>'
    );
  }

  function renderQueueModalData(data) {
    currentQueue = data.queue || [];
    updateBadges(currentQueue.length);

    const tbody = document.getElementById('cards-queue-tbody');
    if (tbody) {
      if (!currentQueue.length) {
        tbody.innerHTML = '<tr><td colspan="5" class="text-muted">قائمة طباعة الكروت فارغة — أضف طلاباً من الجدول أو عبر البحث السريع أعلاه.</td></tr>';
      } else {
        tbody.innerHTML = currentQueue.map((s) =>
          '<tr>' +
            '<td><strong>' + CP.escapeHtml(s.full_name) + '</strong><div class="text-muted ltr-num" style="font-size:0.76rem;">' + CP.escapeHtml(s.student_code) + '</div></td>' +
            '<td>' + CP.escapeHtml(s.grade) + '<div class="text-muted" style="font-size:0.76rem;">' + CP.escapeHtml(s.group_name || '—') + '</div></td>' +
            '<td class="ltr-num"><strong>' + CP.escapeHtml(s.permanent_barcode) + '</strong></td>' +
            '<td class="ltr-num">' + Number(s.card_print_count || 0) + '</td>' +
            '<td><button type="button" class="btn btn-ghost btn-sm text-danger" data-card-remove="' + Number(s.id) + '">إزالة</button></td>' +
          '</tr>'
        ).join('');

        tbody.querySelectorAll('[data-card-remove]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            await removeFromQueue(Number(btn.getAttribute('data-card-remove')));
          });
        });
      }
    }

    const histBody = document.getElementById('cards-batches-history-tbody');
    if (histBody) {
      const batches = data.batches || [];
      histBody.innerHTML = batches.length
        ? batches.map((b) =>
            '<tr>' +
              '<td class="ltr-num"><strong>' + CP.escapeHtml(b.batch_code) + '</strong></td>' +
              '<td class="ltr-num">' + Number(b.total_cards || 0) + ' كارت</td>' +
              '<td class="ltr-num">' + CP.escapeHtml(String(b.printed_at || '').slice(0, 16)) + '</td>' +
              '<td class="ltr-num">' + CP.escapeHtml(b.printed_by_username || '—') + '</td>' +
              '<td>' + (b.is_reprint ? '<span class="badge badge-warning">إعادة طباعة</span>' : '<span class="badge badge-success">طباعة جديدة</span>') + '</td>' +
            '</tr>'
          ).join('')
        : '<tr><td colspan="5" class="text-muted">لم يتم طباعة دفعات بعد.</td></tr>';
    }
  }

  async function refreshQueueBadge() {
    const app = window.CenterProApp;
    if (!app?.effectiveModules?.students) return;
    try {
      const data = await CP.apiFetch(app.apiBase + '/cards/queue');
      updateBadges((data.queue || []).length);
      return data;
    } catch {
      return null;
    }
  }

  async function loadQueueModal() {
    const app = window.CenterProApp;
    const data = await CP.apiFetch(app.apiBase + '/cards/queue');
    renderQueueModalData(data);
    document.getElementById('cards-a4-preview-wrap')?.classList.add('hidden');
  }

  async function openQueueModal() {
    init();
    const app = window.CenterProApp;
    try {
      await loadQueueModal();
      app.openModal('cards-queue-modal');
    } catch (err) {
      CP.showToast(err.message || 'تعذر تحميل قائمة طباعة الكروت', 'error');
    }
  }

  async function addStudentToQueue(studentId, opts = {}) {
    const app = window.CenterProApp;
    const feeInput = document.getElementById('cards-queue-fee-input');
    const feeVal = opts.cardFeeAmount !== undefined
      ? Number(opts.cardFeeAmount)
      : Number(feeInput?.value || 30);

    try {
      const res = await CP.apiFetch(app.apiBase + '/cards/queue/add', {
        method: 'POST',
        body: {
          studentId: Number(studentId),
          collectPayment: Boolean(opts.collectPayment),
          cardFeeAmount: feeVal,
          method: opts.method || 'cash',
        },
      });
      if (res.alreadyQueued) {
        CP.showToast('الطالب موجود بالفعل في قائمة الطباعة', 'info');
      } else {
        CP.showToast('تمت إضافة الطالب إلى قائمة طباعة الكروت', 'success');
      }
      await refreshQueueBadge();
      const modal = document.getElementById('cards-queue-modal');
      if (modal && !modal.classList.contains('hidden')) {
        await loadQueueModal();
      }
      if (app.currentView === 'students' && Mods.students?.load) {
        await Mods.students.load();
      }
      return res;
    } catch (err) {
      CP.showToast(err.message || 'تعذر إضافة الطالب لقائمة الطباعة', 'error');
      return null;
    }
  }

  async function removeFromQueue(studentId) {
    const app = window.CenterProApp;
    try {
      await CP.apiFetch(app.apiBase + '/cards/queue/remove', {
        method: 'POST',
        body: { studentId: Number(studentId) },
      });
      CP.showToast('تمت إزالة الطالب من قائمة الطباعة', 'info');
      await loadQueueModal();
      if (app.currentView === 'students' && Mods.students?.load) {
        await Mods.students.load();
      }
    } catch (err) {
      CP.showToast(err.message || 'تعذر إزالة الطالب', 'error');
    }
  }

  function renderA4Sheet(cards, containerEl) {
    if (!containerEl) return;
    const app = window.CenterProApp;
    const centerName = app.tenant?.brandName || 'سنتر برو';
    const pages = [];
    for (let i = 0; i < cards.length; i += 8) {
      const slice = cards.slice(i, i + 8);
      pages.push(
        '<div class="cards-a4-grid" style="' + (i + 8 < cards.length ? 'page-break-after:always;margin-bottom:12mm;' : '') + '">' +
          slice.map((c) => buildCr80CardHtml(c, centerName)).join('') +
        '</div>'
      );
    }
    containerEl.innerHTML = pages.join('');
  }

  function previewAndPrintA4() {
    if (!currentQueue.length) {
      CP.showToast('قائمة الطباعة فارغة — أضف طلاباً أولاً', 'warning');
      return;
    }
    const previewWrap = document.getElementById('cards-a4-preview-wrap');
    const printSheet = document.getElementById('cards-a4-print-sheet');
    renderA4Sheet(currentQueue, previewWrap);
    previewWrap?.classList.remove('hidden');
    renderA4Sheet(currentQueue, printSheet);
    window.CenterProApp.printTarget('print-card-batch');
  }

  async function downloadPrintShopPdf() {
    if (!currentQueue.length) {
      CP.showToast('قائمة الطباعة فارغة — أضف طلاباً أولاً', 'warning');
      return;
    }
    if (!CP.CardExporter?.exportCardsPdf) {
      CP.showToast('أداة تصدير PDF غير جاهزة', 'error');
      return;
    }
    const app = window.CenterProApp;
    const layout = document.getElementById('cards-pdf-layout-select')?.value === 'pvc' ? 'pvc' : 'a4';
    const btn = document.getElementById('cards-download-pdf-btn');
    if (btn) btn.disabled = true;
    try {
      const result = await CP.CardExporter.exportCardsPdf({
        cards: currentQueue,
        centerName: app.tenant?.brandName || 'سنتر برو',
        slug: app.slug || 'center',
        primaryColor: app.tenant?.primaryColor || '#0f766e',
        layout,
      });
      CP.showToast(
        'تم تجهيز وتحميل ملف المطبعة (' + currentQueue.length + ' كارت) بصيغة ' + (layout === 'pvc' ? 'PVC' : 'A4') + ' — جاهز للإرسال على واتساب',
        'success'
      );
      return result;
    } catch (err) {
      CP.showToast(err.message || 'تعذر إنشاء ملف PDF للمطبعة', 'error');
      return null;
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  function downloadPrintShopCsv() {
    if (!currentQueue.length) {
      CP.showToast('قائمة الطباعة فارغة — أضف طلاباً أولاً', 'warning');
      return;
    }
    const app = window.CenterProApp;
    window.open(app.apiBase + '/cards/queue/export-csv', '_blank', 'noopener');
    CP.showToast('جاري تحميل شيت بيانات المطبعة (Excel CSV)', 'info');
  }

  async function confirmBatchPrinted() {
    if (!currentQueue.length) {
      CP.showToast('لا توجد كروت في القائمة للتأكيد', 'warning');
      return;
    }
    const app = window.CenterProApp;
    try {
      const res = await CP.apiFetch(app.apiBase + '/cards/batches/print', {
        method: 'POST',
        body: { studentIds: currentQueue.map((s) => Number(s.id)) },
      });
      CP.showToast('تم تأكيد طباعة دفعة (' + res.batch.batch_code + ') وتصفير القائمة', 'success');
      await loadQueueModal();
      if (app.currentView === 'students' && Mods.students?.load) {
        await Mods.students.load();
      }
    } catch (err) {
      CP.showToast(err.message || 'تعذر تأكيد طباعة الدفعة', 'error');
    }
  }

  async function runQuickSearch(query) {
    const app = window.CenterProApp;
    const box = document.getElementById('cards-quick-search-results');
    if (!box) return;
    const q = String(query || '').trim();
    if (!q) {
      box.classList.add('hidden');
      box.innerHTML = '';
      return;
    }
    try {
      const res = await CP.apiFetch(app.apiBase + '/students?limit=8&search=' + encodeURIComponent(q));
      const list = res.students || [];
      box.classList.remove('hidden');
      if (!list.length) {
        box.innerHTML = '<div class="cards-quick-result-item text-muted">لا يوجد طلاب مطابقون.</div>';
        return;
      }
      box.innerHTML = list.map((s) => {
        const inQueue = s.card_status === 'queued';
        return (
          '<div class="cards-quick-result-item">' +
            '<div>' +
              '<strong>' + CP.escapeHtml(s.full_name) + '</strong> ' +
              '<span class="ltr-num text-muted">(' + CP.escapeHtml(s.student_code) + ' • ' + CP.escapeHtml(s.permanent_barcode || '') + ')</span>' +
            '</div>' +
            (inQueue
              ? '<span class="badge badge-info">في القائمة</span>'
              : '<button type="button" class="btn btn-primary btn-sm" data-quick-add-card="' + Number(s.id) + '">إضافة + تحصيل</button>') +
          '</div>'
        );
      }).join('');

      box.querySelectorAll('[data-quick-add-card]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const sid = Number(btn.getAttribute('data-quick-add-card'));
          await addStudentToQueue(sid, { collectPayment: true });
          document.getElementById('cards-quick-search-input').value = '';
          box.classList.add('hidden');
          box.innerHTML = '';
        });
      });
    } catch {
      box.classList.add('hidden');
    }
  }

  function init() {
    if (initialized) return;
    initialized = true;

    document.getElementById('cards-open-queue-btn')?.addEventListener('click', openQueueModal);
    document.getElementById('att-open-card-queue-btn')?.addEventListener('click', openQueueModal);
    document.getElementById('cards-download-pdf-btn')?.addEventListener('click', downloadPrintShopPdf);
    document.getElementById('cards-download-csv-btn')?.addEventListener('click', downloadPrintShopCsv);
    document.getElementById('cards-preview-a4-btn')?.addEventListener('click', previewAndPrintA4);
    document.getElementById('cards-confirm-printed-btn')?.addEventListener('click', confirmBatchPrinted);

    document.getElementById('cards-quick-search-input')?.addEventListener('input', (e) => {
      clearTimeout(searchTimer);
      const val = e.target.value;
      searchTimer = setTimeout(() => runQuickSearch(val), 200);
    });
  }

  Mods.cards = {
    init,
    openQueueModal,
    refreshQueueBadge,
    addStudentToQueue,
    removeFromQueue,
  };
})();
