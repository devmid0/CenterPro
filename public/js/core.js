(function () {
  const CP = (window.CenterPro = window.CenterPro || {});

  function escapeHtml(val) {
    if (val === null || val === undefined) return '';
    return String(val)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatEGP(amount) {
    const num = Number(amount || 0);
    const formatted = Number.isFinite(num)
      ? num.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 })
      : '0';
    return formatted + ' ج.م';
  }

  function shadeHex(hex, percent) {
    const m = /^#([0-9a-fA-F]{6})$/.exec(String(hex || '').trim());
    if (!m) return hex;
    const num = parseInt(m[1], 16);
    const r = Math.max(0, Math.min(255, ((num >> 16) & 255) + percent));
    const g = Math.max(0, Math.min(255, ((num >> 8) & 255) + percent));
    const b = Math.max(0, Math.min(255, (num & 255) + percent));
    return '#' + ((1 << 24) + (r << 16) + (g << 8) + b).toString(16).slice(1);
  }

  function applyBrandTheme(primaryColor, accentColor) {
    const root = document.documentElement;
    if (primaryColor && /^#[0-9a-fA-F]{6}$/.test(primaryColor)) {
      root.style.setProperty('--brand-primary', primaryColor);
      root.style.setProperty('--brand-primary-hover', shadeHex(primaryColor, -18));
    }
    if (accentColor && /^#[0-9a-fA-F]{6}$/.test(accentColor)) {
      root.style.setProperty('--brand-accent', accentColor);
      root.style.setProperty('--brand-accent-hover', shadeHex(accentColor, -18));
    }
  }

  function showToast(message, type = 'info') {
    const container = document.getElementById('toast-container');
    if (!container) return;
    const toast = document.createElement('div');
    toast.className = 'toast toast-' + type;
    toast.setAttribute('role', 'status');

    const msgSpan = document.createElement('span');
    msgSpan.textContent = String(message || '');

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'toast-close';
    closeBtn.setAttribute('aria-label', 'إغلاق');
    closeBtn.textContent = '✕';
    closeBtn.addEventListener('click', () => toast.remove());

    toast.appendChild(msgSpan);
    toast.appendChild(closeBtn);
    container.appendChild(toast);

    setTimeout(() => {
      if (toast.parentNode) toast.remove();
    }, 4500);
  }

  let audioCtx = null;
  function playScanTone(kind = 'green') {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      if (!audioCtx) audioCtx = new Ctx();
      if (audioCtx.state === 'suspended') {
        audioCtx.resume().catch(() => {});
      }
      const now = audioCtx.currentTime;
      const notes = kind === 'red'
        ? [260, 190]
        : kind === 'repeat'
          ? [440, 440]
          : [587.33, 880];
      const waveType = kind === 'red'
        ? 'sawtooth'
        : kind === 'repeat'
          ? 'triangle'
          : 'sine';
      notes.forEach((freq, idx) => {
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        osc.type = waveType;
        osc.frequency.setValueAtTime(freq, now + idx * 0.12);
        gain.gain.setValueAtTime(0.001, now + idx * 0.12);
        gain.gain.exponentialRampToValueAtTime(0.14, now + idx * 0.12 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.12 + 0.16);
        osc.connect(gain);
        gain.connect(audioCtx.destination);
        osc.start(now + idx * 0.12);
        osc.stop(now + idx * 0.12 + 0.18);
      });
    } catch {
      // ignore Web Audio failure on headless or muted browsers
    }
  }

  function generateClientOpId() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
      return window.crypto.randomUUID();
    }
    return 'op-' + Date.now() + '-' + Math.random().toString(36).slice(2, 10);
  }

  function queueStorageKey(slug) {
    return 'centerpro_offline_queue:' + (slug || 'default');
  }

  function getOfflineQueue(slug) {
    try {
      const raw = localStorage.getItem(queueStorageKey(slug));
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function saveOfflineQueue(slug, items) {
    try {
      localStorage.setItem(queueStorageKey(slug), JSON.stringify(items));
    } catch {
      // ignore storage quota errors
    }
    if (CP.OfflineDB && typeof CP.OfflineDB.setPendingOps === 'function') {
      CP.OfflineDB.setPendingOps(slug, items).catch(() => {});
    }
    updateOfflineBadge(slug);
  }

  async function hydrateOfflineQueue(slug) {
    if (!CP.OfflineDB || typeof CP.OfflineDB.getPendingOps !== 'function') return;
    try {
      const localItems = getOfflineQueue(slug);
      const idbItems = await CP.OfflineDB.getPendingOps(slug);
      if (localItems.length === 0 && idbItems.length > 0) {
        try {
          localStorage.setItem(queueStorageKey(slug), JSON.stringify(idbItems));
        } catch {}
        updateOfflineBadge(slug);
      } else if (localItems.length > 0 && idbItems.length === 0) {
        await CP.OfflineDB.setPendingOps(slug, localItems);
      }
    } catch {
      // ignore IDB hydration errors
    }
  }

  function enqueueOfflineOp(slug, op) {
    const queue = getOfflineQueue(slug);
    queue.push({
      clientOpId: op.clientOpId || generateClientOpId(),
      method: op.method || 'POST',
      path: op.path,
      body: op.body || {},
      queuedAt: new Date().toISOString(),
    });
    saveOfflineQueue(slug, queue);
  }

  function updateOfflineBadge(slug) {
    const badge = document.getElementById('offline-queue-badge');
    if (badge) {
      badge.textContent = String(getOfflineQueue(slug).length);
    }
  }

  function isOfflineSimEnabled() {
    const toggle = document.getElementById('offline-sim-toggle');
    return Boolean(toggle && toggle.checked);
  }

  async function apiFetch(url, options = {}) {
    const method = (options.method || 'GET').toUpperCase();
    const headers = { ...(options.headers || {}) };
    const clientOpId = options.clientOpId || (method !== 'GET' ? generateClientOpId() : null);
    if (clientOpId) {
      headers['X-Client-Op-Id'] = clientOpId;
    }

    let payloadBody = options.body;
    if (payloadBody && typeof payloadBody === 'object' && !(payloadBody instanceof FormData)) {
      headers['Content-Type'] = 'application/json; charset=utf-8';
      payloadBody = JSON.stringify(payloadBody);
    }

    const canQueue = Boolean(options.allowOfflineQueue && method !== 'GET' && options.slug);
    if (canQueue && (!navigator.onLine || isOfflineSimEnabled())) {
      enqueueOfflineOp(options.slug, {
        clientOpId,
        method,
        path: url,
        body: options.body || {},
      });
      showToast('تم حفظ العملية في الطابور المحلي (أوفلاين) لحين عودة الاتصال', 'warning');
      return { offlineQueued: true, clientOpId };
    }

    let response;
    try {
      response = await fetch(url, {
        method,
        headers,
        body: payloadBody,
        credentials: 'same-origin',
      });
    } catch (netErr) {
      if (canQueue) {
        enqueueOfflineOp(options.slug, {
          clientOpId,
          method,
          path: url,
          body: options.body || {},
        });
        showToast('تعذر الاتصال بالخادم — تم حفظ العملية محلياً للمزامنة لاحقاً', 'warning');
        return { offlineQueued: true, clientOpId };
      }
      throw netErr;
    }

    const contentType = response.headers.get('content-type') || '';
    const data = contentType.includes('application/json') ? await response.json() : await response.text();

    if (!response.ok) {
      const errObj = (data && data.error) || {};
      const err = new Error(errObj.message || 'حدث خطأ غير متوقع');
      err.status = response.status;
      err.code = errObj.code || 'HTTP_ERROR';
      err.details = errObj.details || null;

      if (err.code === 'MODULE_LOCKED') {
        const banner = document.getElementById('module-locked-banner');
        if (banner) banner.classList.remove('hidden');
      }
      throw err;
    }

    return data;
  }

  const THEME_STORAGE_KEY = 'centerpro_theme';

  const SUN_SVG =
    '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<circle cx="12" cy="12" r="4"/>' +
      '<path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/>' +
      '<path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/>' +
    '</svg>';

  const MOON_SVG =
    '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>' +
    '</svg>';

  function getTheme() {
    const attr = document.documentElement.dataset.theme;
    if (attr === 'dark' || attr === 'light') return attr;
    try {
      const saved = localStorage.getItem(THEME_STORAGE_KEY);
      if (saved === 'dark' || saved === 'light') return saved;
    } catch {}
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }

  function renderThemeButtons(theme) {
    const isDark = theme === 'dark';
    const label = isDark ? 'الوضع النهاري' : 'الوضع الليلي';
    const title = isDark ? 'التبديل للوضع النهاري المشرق' : 'التبديل للوضع الليلي المريح للعين';
    document.querySelectorAll('[data-theme-toggle]').forEach((btn) => {
      btn.setAttribute('aria-pressed', isDark ? 'true' : 'false');
      btn.setAttribute('aria-label', title);
      btn.setAttribute('title', title);
      const compact = btn.hasAttribute('data-theme-compact');
      btn.innerHTML =
        (isDark ? SUN_SVG : MOON_SVG) +
        (compact ? '' : '<span class="theme-toggle-text">' + escapeHtml(label) + '</span>');
    });
  }

  function setTheme(theme, persist = true) {
    const resolved = theme === 'dark' ? 'dark' : 'light';
    document.documentElement.dataset.theme = resolved;
    document.documentElement.style.colorScheme = resolved;
    if (persist) {
      try {
        localStorage.setItem(THEME_STORAGE_KEY, resolved);
      } catch {}
    }
    renderThemeButtons(resolved);
    return resolved;
  }

  function toggleTheme() {
    return setTheme(getTheme() === 'dark' ? 'light' : 'dark', true);
  }

  function initThemeToggles() {
    const current = getTheme();
    setTheme(current, false);
    document.querySelectorAll('[data-theme-toggle]').forEach((btn) => {
      if (btn.dataset.themeBound === '1') return;
      btn.dataset.themeBound = '1';
      btn.addEventListener('click', () => {
        toggleTheme();
      });
    });
  }

  window.addEventListener('storage', (e) => {
    if (e.key === THEME_STORAGE_KEY && (e.newValue === 'dark' || e.newValue === 'light')) {
      setTheme(e.newValue, false);
    }
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initThemeToggles);
  } else {
    initThemeToggles();
  }

  function registerServiceWorker() {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    }
  }

  CP.escapeHtml = escapeHtml;
  CP.formatEGP = formatEGP;
  CP.applyBrandTheme = applyBrandTheme;
  CP.showToast = showToast;
  CP.playScanTone = playScanTone;
  CP.generateClientOpId = generateClientOpId;
  CP.getOfflineQueue = getOfflineQueue;
  CP.saveOfflineQueue = saveOfflineQueue;
  CP.hydrateOfflineQueue = hydrateOfflineQueue;
  CP.enqueueOfflineOp = enqueueOfflineOp;
  CP.updateOfflineBadge = updateOfflineBadge;
  CP.isOfflineSimEnabled = isOfflineSimEnabled;
  CP.apiFetch = apiFetch;
  CP.getTheme = getTheme;
  CP.setTheme = setTheme;
  CP.toggleTheme = toggleTheme;
  CP.initThemeToggles = initThemeToggles;
  CP.registerServiceWorker = registerServiceWorker;
})();
