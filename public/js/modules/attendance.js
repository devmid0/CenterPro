(function () {
  const CP = window.CenterPro;
  const Mods = (window.CenterProModules = window.CenterProModules || {});

  let initialized = false;
  let cameraStream = null;
  let cameraTimer = null;

  function renderRecords(records) {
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
      const [lbl, cls] = statusMap[r.status] || [r.status, 'badge-neutral'];
      return '<tr>' +
        '<td class="ltr-num"><strong>' + CP.escapeHtml(r.student_code) + '</strong></td>' +
        '<td>' + CP.escapeHtml(r.full_name) + '</td>' +
        '<td><span class="badge ' + cls + '">' + CP.escapeHtml(lbl) + '</span></td>' +
        '<td>' + (r.is_makeup ? 'تعويض غياب' : 'حضور أساسي') + '</td>' +
        '<td class="ltr-num">' + CP.escapeHtml(String(r.scanned_at || '').slice(11, 16) || '—') + '</td>' +
        '<td>' + (r.alert_level === 'red'
          ? '<span class="badge badge-danger">' + CP.escapeHtml(r.alert_reason || 'تنبيه') + '</span>'
          : '<span class="badge badge-success">سداد ساري</span>') + '</td>' +
      '</tr>';
    }).join('');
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
      return;
    }
    const res = await CP.apiFetch(app.apiBase + '/attendance/sessions/' + sessId + '/records');
    renderRecords(res.records || []);
    renderOpenAbsences(res.openAbsences || []);
  }

  function normalizeScannedCode(raw) {
    const txt = String(raw || '').trim();
    if (txt.includes(':')) {
      return txt.split(':').pop().trim();
    }
    return txt;
  }

  async function submitScan() {
    const app = window.CenterProApp;
    const input = document.getElementById('att-scan-input');
    const banner = document.getElementById('att-alert-banner');
    const sessId = Number(document.getElementById('att-session-select')?.value);
    const identifier = normalizeScannedCode(input.value);
    const isMakeup = Boolean(document.getElementById('att-makeup-checkbox')?.checked);
    const makeupForSessionId = document.getElementById('att-makeup-absent-select')?.value
      ? Number(document.getElementById('att-makeup-absent-select').value)
      : null;

    if (!sessId) {
      CP.showToast('يرجى اختيار أو فتح حصة أولاً', 'error');
      return;
    }
    if (!identifier) {
      CP.showToast('اكتب كود الطالب أو امسح الكارنيه', 'error');
      return;
    }

    try {
      const res = await CP.apiFetch(app.apiBase + '/attendance/scan', {
        method: 'POST',
        slug: app.slug,
        allowOfflineQueue: true,
        body: { sessionId: sessId, identifier, isMakeup, makeupForSessionId },
      });

      if (res.offlineQueued) {
        banner.className = '';
        banner.textContent = 'تم حفظ حضور (' + identifier + ') محلياً للمزامنة لاحقاً.';
        input.value = '';
        input.focus();
        return;
      }

      const isRed = res.alertLevel === 'red';
      banner.className = isRed ? 'is-red' : 'is-green';
      banner.textContent =
        (isRed ? 'تنبيه أحمر — ' : 'حضور مقبول — ') +
        res.student.full_name + ' (' + res.student.student_code + '): ' + res.alertReason;

      CP.playScanTone(isRed ? 'red' : 'green');
      input.value = '';
      input.focus();
      await loadSessionRecords();
    } catch (err) {
      CP.playScanTone('red');
      banner.className = 'is-red';
      banner.textContent = err.message || 'تعذر تسجيل الحضور';
      CP.showToast(err.message || 'تعذر تسجيل الحضور', 'error');
    }
  }

  function stopCamera() {
    if (cameraTimer) {
      clearInterval(cameraTimer);
      cameraTimer = null;
    }
    if (cameraStream) {
      cameraStream.getTracks().forEach((t) => t.stop());
      cameraStream = null;
    }
    document.querySelector('.att-camera-box')?.classList.add('hidden');
  }

  async function toggleCamera() {
    const box = document.querySelector('.att-camera-box');
    const video = document.getElementById('att-camera-video');
    if (cameraStream) {
      stopCamera();
      return;
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      CP.showToast('الكاميرا غير متاحة في هذا المتصفح — يمكنك المسح بالاسكانر أو الإدخال اليدوي', 'warning');
      return;
    }
    try {
      cameraStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      video.srcObject = cameraStream;
      await video.play();
      box.classList.remove('hidden');

      if ('BarcodeDetector' in window) {
        const detector = new window.BarcodeDetector({ formats: ['qr_code', 'code_39', 'code_128'] });
        cameraTimer = setInterval(async () => {
          try {
            const codes = await detector.detect(video);
            if (codes && codes.length > 0 && codes[0].rawValue) {
              document.getElementById('att-scan-input').value = codes[0].rawValue;
              stopCamera();
              await submitScan();
            }
          } catch {
            // ignore frame detect error
          }
        }, 450);
      } else {
        CP.showToast('تم فتح الكاميرا — المتصفح لا يدعم BarcodeDetector التلقائي، استخدم الإدخال أو الاسكانر اليدوي', 'info');
      }
    } catch {
      CP.showToast('تعذر الوصول للكاميرا — تحقق من الأذونات أو استخدم الكود اليدوي', 'warning');
    }
  }

  function init() {
    if (initialized) return;
    initialized = true;

    document.getElementById('att-session-select')?.addEventListener('change', loadSessionRecords);
    document.getElementById('att-scan-submit-btn')?.addEventListener('click', submitScan);
    document.getElementById('att-camera-btn')?.addEventListener('click', toggleCamera);

    document.getElementById('att-scan-input')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        submitScan();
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
    const res = await CP.apiFetch(app.apiBase + '/attendance/sessions?branchId=' + encodeURIComponent(app.branchId()));
    const sessions = res.sessions || [];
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

  Mods.attendance = { load };
})();
