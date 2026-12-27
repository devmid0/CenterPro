(function () {
  const CP = window.CenterPro;
  const Mods = (window.CenterProModules = window.CenterProModules || {});

  let initialized = false;
  let cameraStream = null;
  let cameraRafId = null;
  let cameraActive = false;
  let scannerInstance = null;
  let torchEnabled = false;
  let lastFrameCheckAt = 0;

  // O(1) door lookup maps
  const rosterByCode = new Map();
  const rosterById = new Map();
  const presentInSessionIds = new Set();
  const recentScanTimestamps = new Map();
  let lastScannedStudentForQc = null;

  const SCAN_COOLDOWN_MS = 4000;

  function indexRosterStudents(students, slug) {
    rosterByCode.clear();
    rosterById.clear();
    const cleanSlug = String(slug || '').toLowerCase();
    for (const s of students || []) {
      rosterById.set(Number(s.id), s);
      if (s.student_code) {
        const up = String(s.student_code).trim().toUpperCase();
        rosterByCode.set(up, s);
        if (cleanSlug) rosterByCode.set(cleanSlug + ':' + up, s);
      }
      if (s.permanent_barcode) {
        const bc = String(s.permanent_barcode).trim().toUpperCase();
        rosterByCode.set(bc, s);
        if (cleanSlug) rosterByCode.set(cleanSlug + ':' + bc, s);
      }
      rosterByCode.set(String(s.id), s);
    }
  }

  function updateRosterStatusBadge(count, isOffline = false) {
    const el = document.getElementById('att-roster-sync-status');
    if (!el) return;
    if (isOffline) {
      el.className = 'badge badge-warning';
      el.textContent = 'أوفلاين: ' + count + ' طالب في الذاكرة';
    } else {
      el.className = 'badge badge-success';
      el.textContent = 'جاهز بالباب: ' + count + ' طالب';
    }
  }

  async function refreshRoster(forceToast = false) {
    const app = window.CenterProApp;
    try {
      const res = await CP.apiFetch(app.apiBase + '/attendance/roster');
      const students = res.students || [];
      indexRosterStudents(students, app.slug);
      updateRosterStatusBadge(students.length, false);
      if (CP.OfflineDB && typeof CP.OfflineDB.putRoster === 'function') {
        CP.OfflineDB.putRoster(app.slug, students).catch(() => {});
      }
      if (forceToast) {
        CP.showToast('تم تحديث القائمة المحلية (' + students.length + ' طالب)', 'success');
      }
    } catch {
      if (CP.OfflineDB && typeof CP.OfflineDB.getRoster === 'function') {
        const cached = await CP.OfflineDB.getRoster(app.slug);
        indexRosterStudents(cached, app.slug);
        updateRosterStatusBadge(cached.length, true);
        if (forceToast) {
          CP.showToast('تم التحميل من الذاكرة المحلية (' + cached.length + ' طالب)', 'warning');
        }
      }
    }
  }

  function lookupRosterStudent(rawIdentifier, slug) {
    const txt = String(rawIdentifier || '').trim();
    if (!txt) return { student: null, tenantMismatch: false, code: '' };

    if (txt.includes(':')) {
      const idx = txt.indexOf(':');
      const scannedSlug = txt.slice(0, idx).trim().toLowerCase();
      const code = txt.slice(idx + 1).trim().toUpperCase();
      if (scannedSlug && slug && scannedSlug !== String(slug).toLowerCase()) {
        return { student: null, tenantMismatch: true, code };
      }
      return {
        student: rosterByCode.get(code) || null,
        tenantMismatch: false,
        code,
      };
    }

    const up = txt.toUpperCase();
    return {
      student: rosterByCode.get(up) || rosterByCode.get(txt) || null,
      tenantMismatch: false,
      code: up,
    };
  }

  function updateCounters(counters) {
    const c = counters || {};
    const set = (id, val) => {
      const el = document.getElementById(id);
      if (el) el.textContent = String(Number(val || 0));
    };
    set('att-count-present', c.presentCount);
    set('att-count-absent', c.absentCount);
    set('att-count-paid', c.paidCount);
    set('att-count-unpaid', c.unpaidCount);
  }

  function switchAttTab(tabName) {
    document.querySelectorAll('#att-view-tabs [data-att-tab]').forEach((btn) => {
      const active = btn.getAttribute('data-att-tab') === tabName;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    ['records', 'paid', 'unpaid'].forEach((name) => {
      document.getElementById('att-panel-' + name)?.classList.toggle('hidden', name !== tabName);
    });
  }

  function renderRecords(records) {
    presentInSessionIds.clear();
    const tbody = document.getElementById('att-records-tbody');
    if (!tbody) return;
    if (!records.length) {
      tbody.innerHTML = '<tr><td colspan="6" class="text-muted">لا يوجد حضور مسجل لهذه الحصة حتى الآن.</td></tr>';
      return;
    }
    const statusMap = {
      present: ['حاضر', 'badge-success'],
      late: ['متأخر', 'badge-warning'],
      makeup: ['تعويض (ميك أب)', 'badge-info'],
      compensated: ['تم تعويضه', 'badge-primary'],
      absent: ['غائب', 'badge-danger'],
    };
    tbody.innerHTML = records.map((r) => {
      if (['present', 'late', 'makeup'].includes(r.status)) {
        presentInSessionIds.add(Number(r.student_id));
      }
      const [lbl, cls] = statusMap[r.status] || [r.status, 'badge-neutral'];
      return '<tr>' +
        '<td class="ltr-num"><strong>' + CP.escapeHtml(r.student_code) + '</strong>' +
          (r.permanent_barcode ? '<div class="text-muted" style="font-size:0.74rem;">' + CP.escapeHtml(r.permanent_barcode) + '</div>' : '') +
        '</td>' +
        '<td>' + CP.escapeHtml(r.full_name) + '</td>' +
        '<td><span class="badge ' + cls + '">' + CP.escapeHtml(lbl) + '</span></td>' +
        '<td>' + (r.is_makeup ? 'تعويض غياب' : 'حضور أساسي') + '</td>' +
        '<td class="ltr-num">' + CP.escapeHtml(String(r.scanned_at || '').slice(11, 16) || '—') + '</td>' +
        '<td>' + (r.alert_level === 'red'
          ? '<span class="badge badge-danger">' + CP.escapeHtml(r.alert_reason || 'تنبيه') + '</span>'
          : (r.student_status === 'exempt'
              ? '<span class="badge badge-info">منحة / إعفاء</span>'
              : '<span class="badge badge-success">سداد ساري</span>')) + '</td>' +
      '</tr>';
    }).join('');
  }

  function renderPaidAndUnpaidTabs(paidStudents, unpaidStudents) {
    const paidTbody = document.getElementById('att-paid-tbody');
    if (paidTbody) {
      paidTbody.innerHTML = (paidStudents || []).length
        ? paidStudents.map((s) =>
            '<tr>' +
              '<td class="ltr-num"><strong>' + CP.escapeHtml(s.permanent_barcode || s.student_code) + '</strong></td>' +
              '<td>' + CP.escapeHtml(s.full_name) + '</td>' +
              '<td>' + CP.escapeHtml(s.group_name || '—') + '</td>' +
              '<td>' + (s.student_status === 'exempt'
                ? '<span class="badge badge-info">منحة / إعفاء</span>'
                : '<span class="badge badge-success">خالص</span>') + '</td>' +
              '<td>' + (s.attendance_status
                ? '<span class="badge badge-primary">' + CP.escapeHtml(s.attendance_status) + '</span>'
                : '<span class="text-muted">لم يحضر بعد</span>') + '</td>' +
            '</tr>'
          ).join('')
        : '<tr><td colspan="5" class="text-muted">لا يوجد طلاب دافعون في هذه المجموعة.</td></tr>';
    }

    const unpaidTbody = document.getElementById('att-unpaid-tbody');
    if (unpaidTbody) {
      unpaidTbody.innerHTML = (unpaidStudents || []).length
        ? unpaidStudents.map((s) =>
            '<tr>' +
              '<td class="ltr-num"><strong>' + CP.escapeHtml(s.permanent_barcode || s.student_code) + '</strong></td>' +
              '<td>' + CP.escapeHtml(s.full_name) + '</td>' +
              '<td class="ltr-num text-danger"><strong>' + CP.formatEGP(s.unpaid_balance) + '</strong></td>' +
              '<td>' + (s.attendance_status
                ? '<span class="badge badge-primary">' + CP.escapeHtml(s.attendance_status) + '</span>'
                : '<span class="text-muted">لم يحضر بعد</span>') + '</td>' +
              '<td><button type="button" class="btn btn-primary btn-sm" data-att-qc-stu="' + Number(s.id) + '" data-att-qc-amt="' + Number(s.unpaid_balance) + '" data-att-qc-name="' + CP.escapeHtml(s.full_name) + '">تحصيل سريع</button></td>' +
            '</tr>'
          ).join('')
        : '<tr><td colspan="5" class="text-muted">جميع طلاب المجموعة مسددون!</td></tr>';

      unpaidTbody.querySelectorAll('[data-att-qc-stu]').forEach((btn) => {
        btn.addEventListener('click', () => {
          openQuickCollectModal({
            id: Number(btn.getAttribute('data-att-qc-stu')),
            full_name: btn.getAttribute('data-att-qc-name'),
            amount: Number(btn.getAttribute('data-att-qc-amt') || 0),
          });
        });
      });
    }
  }

  function renderOpenAbsences(openAbsences) {
    const sel = document.getElementById('att-makeup-absent-select');
    if (!sel) return;
    sel.innerHTML = '<option value="">اختر حصة الغياب المعوّضة...</option>' +
      (openAbsences || []).map((a) =>
        '<option value="' + Number(a.session_id) + '">' +
          CP.escapeHtml(a.student_code + ' — ' + a.full_name + ' (' + a.session_title + ')') +
        '</option>'
      ).join('');
  }

  async function loadSessionRecords() {
    const app = window.CenterProApp;
    const sessId = document.getElementById('att-session-select')?.value;
    if (!sessId) {
      renderRecords([]);
      renderPaidAndUnpaidTabs([], []);
      updateCounters({});
      return;
    }
    const res = await CP.apiFetch(app.apiBase + '/attendance/sessions/' + sessId + '/records');
    renderRecords(res.records || []);
    renderPaidAndUnpaidTabs(res.paidStudents || [], res.unpaidStudents || []);
    updateCounters(res.counters || {});
    renderOpenAbsences(res.openAbsences || []);
  }

  function setAlertBanner({ level, text, quickCollectStudent = null }) {
    const banner = document.getElementById('att-alert-banner');
    const textEl = document.getElementById('att-alert-text');
    const qcBtn = document.getElementById('att-alert-quick-collect-btn');
    if (banner) {
      banner.className = level === 'red' ? 'is-red' : level === 'green' ? 'is-green' : '';
    }
    if (textEl) {
      textEl.textContent = String(text || '');
    }
    lastScannedStudentForQc = quickCollectStudent;
    if (qcBtn) {
      if (quickCollectStudent && Number(quickCollectStudent.amount || 0) > 0) {
        qcBtn.classList.remove('hidden');
        qcBtn.textContent = 'تحصيل سريع (' + CP.formatEGP(quickCollectStudent.amount) + ')';
      } else {
        qcBtn.classList.add('hidden');
      }
    }
  }

  function openQuickCollectModal(stuInfo) {
    if (!stuInfo || !stuInfo.id) return;
    document.getElementById('qc-student-id').value = String(stuInfo.id);
    document.getElementById('qc-student-name').textContent = stuInfo.full_name || '—';
    document.getElementById('qc-amount').value = String(Math.max(1, Number(stuInfo.amount || 0)));
    window.CenterProApp.openModal('att-quick-collect-modal');
  }

  async function submitScan(rawOverride = null, fromCamera = false) {
    const app = window.CenterProApp;
    const input = document.getElementById('att-scan-input');
    const sessId = Number(document.getElementById('att-session-select')?.value);
    const rawCode = String(rawOverride !== null ? rawOverride : input.value).trim();
    const isMakeup = Boolean(document.getElementById('att-makeup-checkbox')?.checked);
    const makeupForSessionId = document.getElementById('att-makeup-absent-select')?.value
      ? Number(document.getElementById('att-makeup-absent-select').value)
      : null;

    if (!sessId) {
      CP.showToast('يرجى اختيار أو فتح حصة أولاً', 'error');
      return;
    }
    if (!rawCode) {
      CP.showToast('اكتب كود الطالب أو امسح الكارنيه', 'error');
      return;
    }

    // 4-second duplicate scan cooldown for continuous camera & double-tap scanner guard
    const lookup = lookupRosterStudent(rawCode, app.slug);
    const cooldownKey = sessId + ':' + (lookup.student ? lookup.student.id : lookup.code);
    const nowMs = Date.now();
    const lastMs = recentScanTimestamps.get(cooldownKey) || 0;
    if (fromCamera && nowMs - lastMs < SCAN_COOLDOWN_MS) {
      return;
    }
    recentScanTimestamps.set(cooldownKey, nowMs);

    if (lookup.tenantMismatch) {
      CP.playScanTone('red');
      setAlertBanner({ level: 'red', text: 'تنبيه: هذا الكارنيه يتبع لسنتر آخر ولا يخص هذا السنتر!' });
      return;
    }

    // Instant <50ms optimistic door feedback from O(1) roster Map
    if (lookup.student) {
      const stu = lookup.student;
      const isExempt = stu.status === 'exempt';
      const unpaid = isExempt ? 0 : Number(stu.unpaid_balance || 0);
      const overdue = isExempt ? 0 : Number(stu.overdue_balance || 0);
      const abs = Number(stu.prior_absences || 0);
      const alreadyPresent = presentInSessionIds.has(Number(stu.id));
      const optimisticRed = overdue > 0 || abs > 0;

      if (alreadyPresent) {
        CP.playScanTone('repeat');
        setAlertBanner({
          level: optimisticRed ? 'red' : 'green',
          text: 'مسح متكرر في نفس الحصة — ' + stu.full_name + ' (' + (stu.permanent_barcode || stu.student_code) + ')',
          quickCollectStudent: unpaid > 0 ? { id: stu.id, full_name: stu.full_name, amount: unpaid } : null,
        });
      } else {
        CP.playScanTone(optimisticRed ? 'red' : 'green');
        const instantMsg = isExempt
          ? 'طالب منحة / إعفاء — ' + stu.full_name + ' (' + stu.student_code + ')'
          : (optimisticRed
              ? 'تنبيه أحمر — ' + stu.full_name + ' (' + stu.student_code + '): ' + (overdue > 0 ? 'متأخرات ' + overdue + ' ج.م' : 'غياب سابق')
              : 'حضور مقبول — ' + stu.full_name + ' (' + stu.student_code + ')');
        setAlertBanner({
          level: optimisticRed ? 'red' : 'green',
          text: instantMsg,
          quickCollectStudent: unpaid > 0 ? { id: stu.id, full_name: stu.full_name, amount: unpaid } : null,
        });
      }
    }

    if (!fromCamera && input) {
      input.value = '';
      input.focus();
    }

    try {
      const res = await CP.apiFetch(app.apiBase + '/attendance/scan', {
        method: 'POST',
        slug: app.slug,
        allowOfflineQueue: true,
        body: { sessionId: sessId, identifier: rawCode, isMakeup, makeupForSessionId },
      });

      if (res.offlineQueued) {
        if (!lookup.student) {
          setAlertBanner({
            level: '',
            text: 'تم حفظ حضور (' + lookup.code + ') محلياً للمزامنة لاحقاً.',
          });
        }
        return;
      }

      const isRed = res.alertLevel === 'red';
      const unpaidBal = Number(res.unpaidBalance || 0);
      const repeatPrefix = res.isRepeatScan ? 'مسح متكرر — ' : (isRed ? 'تنبيه أحمر — ' : 'حضور مقبول — ');

      if (!lookup.student) {
        CP.playScanTone(res.isRepeatScan ? 'repeat' : (isRed ? 'red' : 'green'));
      }

      setAlertBanner({
        level: isRed ? 'red' : 'green',
        text: repeatPrefix + res.student.full_name + ' (' + res.student.student_code + '): ' + res.alertReason,
        quickCollectStudent: unpaidBal > 0 && res.student.status !== 'exempt'
          ? { id: res.student.id, full_name: res.student.full_name, amount: unpaidBal }
          : null,
      });

      await loadSessionRecords();
    } catch (err) {
      CP.playScanTone('red');
      setAlertBanner({ level: 'red', text: err.message || 'تعذر تسجيل الحضور' });
      CP.showToast(err.message || 'تعذر تسجيل الحضور', 'error');
    }
  }

  function stopCamera() {
    cameraActive = false;
    torchEnabled = false;
    if (cameraRafId) {
      cancelAnimationFrame(cameraRafId);
      cameraRafId = null;
    }
    if (cameraStream) {
      cameraStream.getTracks().forEach((t) => t.stop());
      cameraStream = null;
    }
    document.querySelector('.att-camera-box')?.classList.add('hidden');
    document.getElementById('att-camera-status-pill')?.classList.add('hidden');
    document.getElementById('att-camera-torch-btn')?.classList.add('hidden');
    const btn = document.getElementById('att-camera-btn');
    if (btn) {
      const span = btn.querySelector('span');
      if (span) span.textContent = 'فتح الكاميرا (مسح مستمر)';
    }
  }

  async function toggleTorch() {
    if (!cameraStream) return;
    const track = cameraStream.getVideoTracks()[0];
    if (!track || typeof track.applyConstraints !== 'function') return;
    try {
      torchEnabled = !torchEnabled;
      await track.applyConstraints({ advanced: [{ torch: torchEnabled }] });
      const btn = document.getElementById('att-camera-torch-btn');
      if (btn) {
        const span = btn.querySelector('span');
        if (span) span.textContent = torchEnabled ? 'إطفاء الفلاش' : 'فلاش الكاميرا';
      }
    } catch {
      torchEnabled = false;
      CP.showToast('الفلاش غير مدعوم على هذا الجهاز', 'warning');
    }
  }

  async function toggleCamera() {
    const box = document.querySelector('.att-camera-box');
    const video = document.getElementById('att-camera-video');
    const statusPill = document.getElementById('att-camera-status-pill');
    const torchBtn = document.getElementById('att-camera-torch-btn');
    const camBtn = document.getElementById('att-camera-btn');

    if (cameraStream) {
      stopCamera();
      return;
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      CP.showToast('الكاميرا غير متاحة في هذا المتصفح — يمكنك المسح بالاسكانر أو الإدخال اليدوي', 'warning');
      return;
    }
    try {
      cameraStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } },
      });
      video.srcObject = cameraStream;
      await video.play();
      cameraActive = true;

      box?.classList.remove('hidden');
      statusPill?.classList.remove('hidden');
      if (camBtn) {
        const span = camBtn.querySelector('span');
        if (span) span.textContent = 'إيقاف الكاميرا';
      }

      const track = cameraStream.getVideoTracks()[0];
      if (track && typeof track.getCapabilities === 'function') {
        const caps = track.getCapabilities();
        if (caps && caps.torch) {
          torchBtn?.classList.remove('hidden');
        }
      }

      if (!scannerInstance && CP.BarcodeDecoder) {
        scannerInstance = await CP.BarcodeDecoder.createScanner();
      }

      if (!scannerInstance || scannerInstance.mode === 'none') {
        CP.showToast('تم فتح الكاميرا — استخدم الاسكانر أو الإدخال اليدوي', 'info');
        return;
      }

      let detecting = false;
      const tick = async (ts) => {
        if (!cameraActive || !cameraStream) return;
        if (!detecting && ts - lastFrameCheckAt >= 75) {
          lastFrameCheckAt = ts;
          detecting = true;
          try {
            const code = await scannerInstance.detect(video);
            if (code) {
              const input = document.getElementById('att-scan-input');
              if (input) input.value = code;
              await submitScan(code, true);
            }
          } catch {
            // ignore frame detection errors
          } finally {
            detecting = false;
          }
        }
        if (cameraActive) {
          cameraRafId = requestAnimationFrame(tick);
        }
      };
      cameraRafId = requestAnimationFrame(tick);
    } catch {
      stopCamera();
      CP.showToast('تعذر الوصول للكاميرا — تحقق من الأذونات أو استخدم الكود اليدوي', 'warning');
    }
  }

  function init() {
    if (initialized) return;
    initialized = true;

    document.getElementById('att-session-select')?.addEventListener('change', loadSessionRecords);
    document.getElementById('att-scan-submit-btn')?.addEventListener('click', () => submitScan(null, false));
    document.getElementById('att-camera-btn')?.addEventListener('click', toggleCamera);
    document.getElementById('att-camera-torch-btn')?.addEventListener('click', toggleTorch);
    document.getElementById('att-roster-refresh-btn')?.addEventListener('click', () => refreshRoster(true));
    document.getElementById('att-open-card-queue-btn')?.addEventListener('click', () => {
      Mods.cards?.openQueueModal?.();
    });

    document.getElementById('att-alert-quick-collect-btn')?.addEventListener('click', () => {
      if (lastScannedStudentForQc) openQuickCollectModal(lastScannedStudentForQc);
    });

    document.querySelectorAll('#att-view-tabs [data-att-tab]').forEach((btn) => {
      btn.addEventListener('click', () => switchAttTab(btn.getAttribute('data-att-tab')));
    });

    document.getElementById('att-scan-input')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        submitScan(null, false);
      }
    });

    document.getElementById('qc-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const app = window.CenterProApp;
      const studentId = Number(document.getElementById('qc-student-id').value);
      const amount = Number(document.getElementById('qc-amount').value);
      const method = document.getElementById('qc-method').value;
      const sessionId = Number(document.getElementById('att-session-select')?.value || 0) || null;
      try {
        const res = await CP.apiFetch(app.apiBase + '/attendance/quick-collect', {
          method: 'POST',
          body: { studentId, sessionId, amount, method },
        });
        CP.showToast('تم التحصيل وإصدار الإيصال ' + res.payment.receipt_number, 'success');
        app.closeModal('att-quick-collect-modal');

        // Update local O(1) roster entry immediately
        const cachedStu = rosterById.get(studentId);
        if (cachedStu && res.alertState) {
          cachedStu.unpaid_balance = res.alertState.unpaidBalance;
          cachedStu.overdue_balance = res.alertState.overdueBalance;
        }
        if (res.alertState) {
          setAlertBanner({
            level: res.alertState.alertLevel,
            text: (res.alertState.alertLevel === 'green' ? 'تم السداد — ' : 'تحديث الحالة — ') +
              res.payment.student_name + ': ' + res.alertState.alertReason,
            quickCollectStudent: res.alertState.unpaidBalance > 0
              ? { id: studentId, full_name: res.payment.student_name, amount: res.alertState.unpaidBalance }
              : null,
          });
        }
        await loadSessionRecords();
      } catch (err) {
        CP.showToast(err.message || 'تعذر إتمام التحصيل السريع', 'error');
      }
    });

    document.getElementById('att-new-session-btn')?.addEventListener('click', () => {
      document.getElementById('att-new-session-form')?.classList.toggle('hidden');
      const d = document.getElementById('att-sess-date');
      if (d && !d.value) d.value = new Date().toISOString().slice(0, 10);
    });

    document.getElementById('att-new-session-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const app = window.CenterProApp;
      try {
        const res = await CP.apiFetch(app.apiBase + '/attendance/sessions', {
          method: 'POST',
          body: {
            groupId: Number(document.getElementById('att-sess-group').value),
            title: document.getElementById('att-sess-title').value.trim(),
            topic: document.getElementById('att-sess-topic').value.trim(),
            sessionDate: document.getElementById('att-sess-date').value,
          },
        });
        CP.showToast('تم فتح الحصة بنجاح', 'success');
        document.getElementById('att-new-session-form').reset();
        document.getElementById('att-new-session-form').classList.add('hidden');
        await load();
        if (res.session?.id) {
          document.getElementById('att-session-select').value = String(res.session.id);
          await loadSessionRecords();
        }
      } catch (err) {
        CP.showToast(err.message || 'تعذر فتح الحصة', 'error');
      }
    });

    document.getElementById('att-sweep-btn')?.addEventListener('click', async () => {
      const app = window.CenterProApp;
      const sessId = document.getElementById('att-session-select')?.value;
      if (!sessId) return;
      try {
        const res = await CP.apiFetch(app.apiBase + '/attendance/sessions/' + sessId + '/sweep', {
          method: 'POST',
          body: {},
        });
        CP.showToast('تم رصد ' + Number(res.markedAbsentCount) + ' طالب غائب', 'info');
        await loadSessionRecords();
      } catch (err) {
        CP.showToast(err.message || 'تعذر رصد الغياب', 'error');
      }
    });
  }

  async function load() {
    init();
    const app = window.CenterProApp;
    const grpSel = document.getElementById('att-sess-group');
    if (grpSel) {
      grpSel.innerHTML = (app.groups || [])
        .map((g) => '<option value="' + Number(g.id) + '">' + CP.escapeHtml(g.name) + '</option>')
        .join('');
    }
    const [sessRes] = await Promise.all([
      CP.apiFetch(app.apiBase + '/attendance/sessions?branchId=' + encodeURIComponent(app.branchId())),
      refreshRoster(false),
    ]);
    const sessions = sessRes.sessions || [];
    const sessSel = document.getElementById('att-session-select');
    if (sessSel) {
      const prev = sessSel.value;
      sessSel.innerHTML = sessions.length
        ? sessions.map((s) => '<option value="' + Number(s.id) + '">' + CP.escapeHtml(s.title + ' — ' + (s.group_name || '') + ' (' + s.session_date + ')') + '</option>').join('')
        : '<option value="">لا توجد حصص — افتح حصة جديدة</option>';
      if (prev && sessions.some((s) => String(s.id) === prev)) {
        sessSel.value = prev;
      }
    }
    await loadSessionRecords();
  }

  Mods.attendance = { load, stopCamera };
})();
