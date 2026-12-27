(function () {
  const CP = window.CenterPro;
  CP.registerServiceWorker();

  function extractSlug() {
    const m = /^\/c\/([a-z0-9-]+)\/portal\/?$/i.exec(window.location.pathname);
    if (m) return m[1].toLowerCase();
    const q = new URLSearchParams(window.location.search).get('slug');
    return (q || 'altafawok').toLowerCase();
  }

  const slug = extractSlug();
  const API_BASE = '/api/t/' + encodeURIComponent(slug);

  const loginCard = document.getElementById('portal-login-card');
  const loginForm = document.getElementById('portal-login-form');
  const identifierInput = document.getElementById('portal-identifier');
  const pinInput = document.getElementById('portal-pin');
  const disambiguateList = document.getElementById('portal-disambiguate-list');
  const dashboardEl = document.getElementById('portal-dashboard');
  const logoutBtn = document.getElementById('portal-logout-btn');
  const studentBadgeEl = document.getElementById('portal-student-badge');

  const attList = document.getElementById('portal-att-list');
  const examsList = document.getElementById('portal-exams-list');
  const paymentsList = document.getElementById('portal-payments-list');
  const bookletsList = document.getElementById('portal-booklets-list');
  const videosList = document.getElementById('portal-videos-list');
  const eventsList = document.getElementById('portal-events-list');

  const videoModal = document.getElementById('portal-video-player-modal');
  const videoTitle = document.getElementById('portal-video-title');
  const videoStageContent = document.getElementById('portal-video-stage-content');
  const watermarkOverlay = document.getElementById('portal-watermark-overlay');
  const hwForm = document.getElementById('portal-hw-form');
  const hwAnswer = document.getElementById('portal-hw-answer');

  let currentStudent = null;
  let activeVideoId = null;

  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const backdrop = btn.closest('.modal-backdrop');
      if (backdrop) backdrop.classList.add('hidden');
    });
  });

  async function bootstrapPortal() {
    try {
      const res = await CP.apiFetch(API_BASE + '/portal/bootstrap');
      const t = res.tenant;
      CP.applyBrandTheme(t.primaryColor, t.accentColor);
      document.getElementById('portal-center-title').textContent = t.brandName + ' — بوابة الطالب';
      document.getElementById('portal-center-subtitle').textContent = t.subject || 'متابعة الحضور والدرجات والحصص المسجلة';

      if (!t.portalEnabled) {
        loginCard.innerHTML = '<div class="badge badge-warning">بوابة الطالب غير مفعّلة في باقة هذا السنتر حالياً</div>';
        return;
      }

      if (res.demoStudentHint && identifierInput && !identifierInput.value) {
        identifierInput.placeholder = 'جرب: اسم الطالب أو ' + res.demoStudentHint.code + ' أو ' + res.demoStudentHint.fatherPhone;
      }

      if (res.authenticated) {
        currentStudent = res.student;
        await loadDashboard();
      } else {
        showLoginView();
      }
    } catch (err) {
      if (err && err.code === 'TENANT_SUSPENDED') {
        if (loginCard) {
          loginCard.classList.remove('hidden');
          loginCard.innerHTML =
            '<div class="badge badge-danger" role="alert" style="display:block;padding:1rem;white-space:normal;line-height:1.6;">' +
              CP.escapeHtml(err.message) +
            '</div>';
        }
        dashboardEl?.classList.add('hidden');
        logoutBtn?.classList.add('hidden');
        return;
      }
      CP.showToast(err.message || 'تعذر تحميل بوابة الطالب', 'error');
    }
  }

  function showLoginView() {
    loginCard.classList.remove('hidden');
    dashboardEl.classList.add('hidden');
    logoutBtn.classList.add('hidden');
  }

  async function loadDashboard() {
    try {
      const data = await CP.apiFetch(API_BASE + '/portal/dashboard');
      currentStudent = data.student;
      loginCard.classList.add('hidden');
      dashboardEl.classList.remove('hidden');
      logoutBtn.classList.remove('hidden');

      studentBadgeEl.innerHTML =
        '<strong>' + CP.escapeHtml(data.student.full_name) + '</strong> — ' +
        '<span class="ltr-num">' + CP.escapeHtml(data.student.student_code) + '</span> • ' +
        CP.escapeHtml(data.student.grade) + ' (' + CP.escapeHtml(data.student.group_name || 'بدون مجموعة') + ')';

      renderReassuranceStrip(data.student, data.reassuranceSummary);
      renderAttendance(data.attendance || []);
      renderExams(data.exams || []);
      renderPayments(data.payments || [], data.invoices || []);
      renderBooklets(data.booklets || []);
      renderVideos(data.videos || []);
      renderEvents(data.revisionEvents || []);
    } catch (err) {
      if (err.status === 401) {
        showLoginView();
        return;
      }
      CP.showToast(err.message || 'تعذر تحميل بيانات الطالب', 'error');
    }
  }

  function renderReassuranceStrip(stu, summary) {
    const strip = document.getElementById('portal-reassurance-strip');
    if (!strip) return;
    const s = summary || {};
    const isExempt = s.paymentState === 'exempt';
    const isPaid = s.paymentState === 'paid';
    const payCardClass = (isPaid || isExempt) ? 'is-ok' : 'is-warn';
    const payHeadline = isExempt
      ? 'منحة / إعفاء ✓'
      : isPaid
        ? 'خالص — مدفوع بالكامل ✓'
        : 'عليه متبقي ' + CP.formatEGP(s.unpaidBalance || 0);
    const paySub = isExempt
      ? 'لا توجد التزامات مالية مطلوبة'
      : isPaid
        ? 'إجمالي المدفوع: ' + CP.formatEGP(s.totalPaidEgp || 0)
        : Number(s.unpaidInvoicesCount || 0) + ' فاتورة مستحقة • مدفوع: ' + CP.formatEGP(s.totalPaidEgp || 0);

    const lastAtt = s.lastAttendance;
    const attStatusAr = {
      present: 'حاضر',
      late: 'متأخر',
      makeup: 'حصة تعويض',
      compensated: 'تم التعويض',
      absent: 'غائب',
    }[lastAtt?.status] || '—';
    const attSub = lastAtt
      ? 'آخر حصة: ' + attStatusAr + ' (' + String(lastAtt.sessionDate || '').slice(0, 10) + ')'
      : 'لا توجد حصص مسجلة بعد';

    const examHeadline = s.examsAveragePct !== null && s.examsAveragePct !== undefined
      ? Number(s.examsAveragePct) + '% متوسط'
      : 'لا توجد امتحانات بعد';

    const statusLabelMap = { active: 'منتظم ✓', exempt: 'منحة / إعفاء ✓', suspended: 'موقوف مؤقتاً', dropped: 'منقطع' };
    const statusLabel = statusLabelMap[stu?.status] || 'منتظم';

    strip.innerHTML =
      '<article class="portal-reassure-card ' + payCardClass + '">' +
        '<span class="portal-reassure-label">حالة السداد (دفع ولا مدفعش)</span>' +
        '<strong class="portal-reassure-value">' + CP.escapeHtml(payHeadline) + '</strong>' +
        '<span class="portal-reassure-sub">' + CP.escapeHtml(paySub) + '</span>' +
      '</article>' +
      '<article class="portal-reassure-card ' + (Number(s.absentCount || 0) === 0 ? 'is-ok' : '') + '">' +
        '<span class="portal-reassure-label">الحضور والغياب</span>' +
        '<strong class="portal-reassure-value ltr-num">' + Number(s.presentCount || 0) + ' حضور • ' + Number(s.absentCount || 0) + ' غياب (' + Number(s.attendanceRate ?? 100) + '%)</strong>' +
        '<span class="portal-reassure-sub">' + CP.escapeHtml(attSub) + '</span>' +
      '</article>' +
      '<article class="portal-reassure-card">' +
        '<span class="portal-reassure-label">الأداء والامتحانات</span>' +
        '<strong class="portal-reassure-value ltr-num">' + CP.escapeHtml(examHeadline) + '</strong>' +
        '<span class="portal-reassure-sub">عدد الامتحانات المرصودة: ' + Number(s.examsCount || 0) + '</span>' +
      '</article>' +
      '<article class="portal-reassure-card">' +
        '<span class="portal-reassure-label">ملف الانتظام</span>' +
        '<strong class="portal-reassure-value">' + CP.escapeHtml(statusLabel) + '</strong>' +
        '<span class="portal-reassure-sub">' + CP.escapeHtml((stu?.branch_name || '') + ' — ' + (stu?.group_name || '')) + '</span>' +
      '</article>';
  }

  function renderAttendance(rows) {
    if (!rows.length) {
      attList.innerHTML = '<div class="text-muted">لا يوجد سجل حضور مسجل بعد.</div>';
      return;
    }
    const statusLabels = {
      present: ['حاضر', 'badge-success'],
      late: ['متأخر', 'badge-warning'],
      makeup: ['تعويض', 'badge-info'],
      compensated: ['تم تعويضه', 'badge-primary'],
      absent: ['غائب', 'badge-danger'],
    };
    attList.innerHTML = rows.map((r) => {
      const [lbl, cls] = statusLabels[r.status] || [r.status, 'badge-neutral'];
      return '<div class="portal-list-item">' +
        '<div><strong>' + CP.escapeHtml(r.session_title) + '</strong><div class="text-muted ltr-num" style="font-size:0.78rem;">' + CP.escapeHtml(r.session_date) + '</div></div>' +
        '<span class="badge ' + cls + '">' + CP.escapeHtml(lbl) + '</span>' +
      '</div>';
    }).join('');
  }

  function renderExams(rows) {
    if (!rows.length) {
      examsList.innerHTML = '<div class="text-muted">لا توجد نتائج امتحانات حتى الآن.</div>';
      return;
    }
    examsList.innerHTML = rows.map((r) => {
      return '<div class="portal-list-item">' +
        '<div><strong>' + CP.escapeHtml(r.exam_title) + '</strong><div class="text-muted ltr-num" style="font-size:0.78rem;">نموذج ' + CP.escapeHtml(r.form_code) + ' • ' + CP.escapeHtml(r.exam_date) + '</div></div>' +
        '<span class="badge badge-primary ltr-num">' + Number(r.score) + ' / ' + Number(r.max_score) + ' (' + Number(r.percentage) + '%)</span>' +
      '</div>';
    }).join('');
  }

  function renderPayments(payments, invoices) {
    const unpaid = invoices.filter((i) => i.status !== 'paid');
    const parts = [];
    unpaid.forEach((inv) => {
      const rem = Number(inv.amount) - Number(inv.paid_amount);
      parts.push('<div class="portal-list-item" style="border-color:var(--danger-border);background:var(--danger-bg);">' +
        '<div><strong>مستحق: ' + CP.escapeHtml(inv.title) + '</strong><div class="text-muted ltr-num" style="font-size:0.78rem;">الاستحقاق: ' + CP.escapeHtml(inv.due_date) + '</div></div>' +
        '<span class="badge badge-danger ltr-num">' + CP.formatEGP(rem) + '</span>' +
      '</div>');
    });
    payments.forEach((p) => {
      parts.push('<div class="portal-list-item">' +
        '<div><strong>إيصال <span class="ltr-num">' + CP.escapeHtml(p.receipt_number) + '</span></strong><div class="text-muted ltr-num" style="font-size:0.78rem;">' + CP.escapeHtml(String(p.paid_at || '').slice(0, 10)) + '</div></div>' +
        '<span class="badge badge-success">' + CP.formatEGP(p.amount) + '</span>' +
      '</div>');
    });
    paymentsList.innerHTML = parts.length ? parts.join('') : '<div class="text-muted">لا توجد مدفوعات مسجلة.</div>';
  }

  function renderBooklets(booklets) {
    if (!booklets.length) {
      bookletsList.innerHTML = '<div class="text-muted">لا توجد ملازم متاحة لصفك الدراسي حالياً.</div>';
      return;
    }
    bookletsList.innerHTML = booklets.map((b) => {
      return '<div class="portal-list-item">' +
        '<div><strong>' + CP.escapeHtml(b.title) + '</strong><div class="text-muted" style="font-size:0.78rem;">' + (b.is_issued ? 'تم الاستلام بالسنتر' : 'متاح للتحميل') + '</div></div>' +
        '<a href="' + API_BASE + '/portal/booklets/' + Number(b.id) + '/download" class="btn btn-soft btn-sm">تحميل PDF</a>' +
      '</div>';
    }).join('');
  }

  function renderVideos(videos) {
    if (!videos.length) {
      videosList.innerHTML = '<div class="text-muted">لا توجد حصص مسجلة متاحة حالياً.</div>';
      return;
    }
    videosList.innerHTML = videos.map((v) => {
      return '<div class="portal-video-card">' +
        '<strong>' + CP.escapeHtml(v.title) + '</strong>' +
        '<div class="text-muted" style="font-size:0.82rem;">' + CP.escapeHtml(v.lesson_topic) + ' • <span class="ltr-num">' + Number(v.duration_min) + ' min</span></div>' +
        (v.my_homework_answer ? '<span class="badge badge-success">تم تسليم الواجب</span>' : '<span class="badge badge-warning">واجب مطلوب</span>') +
        '<button type="button" class="btn btn-primary btn-sm" data-open-video="' + Number(v.id) + '">مشاهدة الحصة والواجب</button>' +
      '</div>';
    }).join('');

    videosList.querySelectorAll('[data-open-video]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const vidId = Number(btn.getAttribute('data-open-video'));
        const vid = videos.find((x) => Number(x.id) === vidId);
        if (!vid) return;
        activeVideoId = vid.id;
        videoTitle.textContent = vid.title;
        videoStageContent.innerHTML =
          '<div style="display:flex;flex-direction:column;gap:0.65rem;align-items:center;">' +
            '<div style="font-size:1.1rem;font-weight:800;">' + CP.escapeHtml(vid.title) + '</div>' +
            '<div style="font-size:0.88rem;opacity:0.85;">' + CP.escapeHtml(vid.homework_prompt || vid.lesson_topic) + '</div>' +
            '<span class="badge badge-primary">بث محمي لطلاب السنتر (' + Number(vid.duration_min) + ' دقيقة)</span>' +
          '</div>';
        const markText = (currentStudent?.student_code || '') + ' • ' + (currentStudent?.phone || '');
        watermarkOverlay.innerHTML = Array.from({ length: 9 })
          .map(() => '<span>' + CP.escapeHtml(markText) + '</span>')
          .join('');
        hwAnswer.value = vid.my_homework_answer || '';
        videoModal.classList.remove('hidden');
      });
    });
  }

  function renderEvents(events) {
    if (!events.length) {
      eventsList.innerHTML = '<div class="text-muted">لا توجد مراجعات مفتوحة للحجز حالياً.</div>';
      return;
    }
    eventsList.innerHTML = events.map((ev) => {
      const cap = Math.min(Number(ev.max_seats), Number(ev.room_capacity || ev.max_seats));
      const full = Number(ev.booked_count) >= cap;
      return '<div class="portal-event-card">' +
        '<strong>' + CP.escapeHtml(ev.title) + '</strong>' +
        '<div class="text-muted" style="font-size:0.82rem;">' + CP.escapeHtml(ev.branch_name) + ' • ' + CP.escapeHtml(ev.room_name) + '</div>' +
        '<div class="ltr-num" style="font-size:0.82rem;">' + CP.escapeHtml(ev.event_date) + ' • ' + CP.escapeHtml(ev.start_time) + '</div>' +
        '<div class="badge ' + (full ? 'badge-danger' : 'badge-info') + ' ltr-num">المقاعد: ' + Number(ev.booked_count) + ' / ' + cap + '</div>' +
        (ev.is_booked
          ? '<span class="badge badge-success">تم حجز مقعدك بنجاح</span>'
          : '<button type="button" class="btn btn-primary btn-sm" data-book-event="' + Number(ev.id) + '" ' + (full ? 'disabled' : '') + '>' + (full ? 'القاعة مكتملة' : 'احجز مقعدك الآن') + '</button>') +
      '</div>';
    }).join('');

    eventsList.querySelectorAll('[data-book-event]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const eventId = Number(btn.getAttribute('data-book-event'));
        btn.disabled = true;
        try {
          await CP.apiFetch(API_BASE + '/portal/events/' + eventId + '/book', { method: 'POST', body: {} });
          CP.showToast('تم حجز مقعدك في المراجعة بنجاح', 'success');
          await loadDashboard();
        } catch (err) {
          CP.showToast(err.message || 'تعذر حجز المقعد', 'error');
          btn.disabled = false;
        }
      });
    });
  }

  async function submitPortalLogin(selectedStudentId = null) {
    const identifier = identifierInput.value.trim();
    const pin = pinInput.value.trim();
    if (!identifier || !pin) {
      CP.showToast('اكتب اسم الطالب أو الكود أو الموبايل ورقم PIN', 'error');
      return;
    }
    try {
      const res = await CP.apiFetch(API_BASE + '/portal/login', {
        method: 'POST',
        body: { identifier, pin, studentId: selectedStudentId },
      });
      if (res.disambiguate && Array.isArray(res.candidates)) {
        disambiguateList.classList.remove('hidden');
        disambiguateList.innerHTML = '<div style="font-weight:800;font-size:0.88rem;margin-bottom:0.35rem;">تم العثور على أكثر من طالب بنفس الرقم — اختر الطالب:</div>' +
          res.candidates.map((c) =>
            '<button type="button" class="disambiguate-btn" data-pick-student="' + Number(c.id) + '">' +
              '<span>' + CP.escapeHtml(c.fullName) + ' (' + CP.escapeHtml(c.grade) + ')</span>' +
              '<span class="badge badge-primary ltr-num">' + CP.escapeHtml(c.studentCode) + '</span>' +
            '</button>'
          ).join('');
        disambiguateList.querySelectorAll('[data-pick-student]').forEach((btn) => {
          btn.addEventListener('click', () => {
            submitPortalLogin(Number(btn.getAttribute('data-pick-student')));
          });
        });
        return;
      }
      disambiguateList.classList.add('hidden');
      CP.showToast('أهلاً بك في بوابة الطالب', 'success');
      await loadDashboard();
    } catch (err) {
      CP.showToast(err.message || 'فشل تسجيل الدخول', 'error');
    }
  }

  if (loginForm) {
    loginForm.addEventListener('submit', (e) => {
      e.preventDefault();
      submitPortalLogin(null);
    });
  }

  if (logoutBtn) {
    logoutBtn.addEventListener('click', async () => {
      await CP.apiFetch(API_BASE + '/portal/logout', { method: 'POST' }).catch(() => {});
      currentStudent = null;
      showLoginView();
    });
  }

  if (hwForm) {
    hwForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!activeVideoId) return;
      const answerText = hwAnswer.value.trim();
      if (!answerText) {
        CP.showToast('اكتب إجابة الواجب أولاً', 'error');
        return;
      }
      try {
        await CP.apiFetch(API_BASE + '/portal/homework', {
          method: 'POST',
          body: { videoId: activeVideoId, answerText },
        });
        CP.showToast('تم إرسال الواجب للمدرس بنجاح', 'success');
        videoModal.classList.add('hidden');
        await loadDashboard();
      } catch (err) {
        CP.showToast(err.message || 'تعذر إرسال الواجب', 'error');
      }
    });
  }

  bootstrapPortal();
})();
