(function () {
  const CP = window.CenterPro;
  const Mods = (window.CenterProModules = window.CenterProModules || {});
  CP.registerServiceWorker();

  function extractSlug() {
    const m = /^\/c\/([a-z0-9-]+)\/?$/i.exec(window.location.pathname);
    if (m) return m[1].toLowerCase();
    const q = new URLSearchParams(window.location.search).get('slug');
    return (q || 'altafawok').toLowerCase();
  }

  const slug = extractSlug();
  const apiBase = '/api/t/' + encodeURIComponent(slug);

  const appState = {
    slug,
    apiBase,
    tenant: null,
    user: null,
    branches: [],
    groups: [],
    allModules: [],
    plans: {},
    effectiveModules: {},
    currentView: 'dashboard',
    branchId() {
      return document.getElementById('branch-filter-select')?.value || 'all';
    },
    openModal(id) {
      document.getElementById(id)?.classList.remove('hidden');
    },
    closeModal(id) {
      document.getElementById(id)?.classList.add('hidden');
    },
    printTarget(bodyClass) {
      document.body.classList.remove('print-receipt', 'print-id-card', 'print-exam-forms', 'print-card-batch');
      if (bodyClass) document.body.classList.add(bodyClass);
      window.print();
      setTimeout(() => {
        document.body.classList.remove('print-receipt', 'print-id-card', 'print-exam-forms', 'print-card-batch');
      }, 400);
    },
    refreshBootstrap: bootstrap,
  };
  window.CenterProApp = appState;

  const loadingBanner = document.getElementById('app-loading-banner');
  const authScreen = document.getElementById('auth-screen');
  const workspaceShell = document.getElementById('workspace-shell');
  const sidebar = document.getElementById('app-sidebar');
  const sidebarBackdrop = document.getElementById('sidebar-backdrop');

  function setLoading(isLoading) {
    if (loadingBanner) loadingBanner.classList.toggle('hidden', !isLoading);
  }

  function closeMobileDrawer() {
    sidebar?.classList.remove('is-open');
    sidebarBackdrop?.classList.remove('is-open');
  }

  function applyTenantHeader(t) {
    CP.applyBrandTheme(t.primaryColor, t.accentColor);
    const initials = String(t.brandName || 'CP').trim().slice(0, 2);
    const badge = document.getElementById('brand-badge');
    const title = document.getElementById('brand-title');
    const planPill = document.getElementById('brand-plan-pill');
    const portalLink = document.getElementById('open-portal-link');
    const authBadge = document.querySelector('.auth-brand-badge');

    if (badge) badge.textContent = initials;
    if (authBadge) authBadge.textContent = initials;
    if (title) title.textContent = t.brandName;
    if (planPill) planPill.textContent = t.planMeta?.nameAr || t.plan;
    if (portalLink) portalLink.href = '/c/' + encodeURIComponent(t.slug) + '/portal';
    document.title = t.brandName + ' | سنتر برو';
  }

  function applySidebarLockStates() {
    const eff = appState.effectiveModules || {};
    document.querySelectorAll('#nav-list .nav-item-btn[data-nav-view]').forEach((btn) => {
      const view = btn.getAttribute('data-nav-view');
      if (view === 'dashboard' || view === 'package_settings') {
        btn.setAttribute('data-locked', 'false');
        return;
      }
      const isUnlocked = Boolean(eff[view]);
      btn.setAttribute('data-locked', isUnlocked ? 'false' : 'true');
    });
  }

  async function renderDashboard() {
    const res = await CP.apiFetch(apiBase + '/dashboard?branchId=' + encodeURIComponent(appState.branchId()));
    const k = res.kpis || {};
    const grid = document.getElementById('dash-kpi-grid');
    if (grid) {
      grid.innerHTML =
        '<div class="kpi-card"><span class="kpi-label">إجمالي الطلاب</span><strong class="kpi-value ltr-num">' + Number(k.totalStudents || 0) + '</strong><span class="kpi-meta">' + Number(k.activeStudents || 0) + ' طالب منتظم</span></div>' +
        '<div class="kpi-card"><span class="kpi-label">حضور اليوم</span><strong class="kpi-value ltr-num">' + Number(k.todayPresent || 0) + '</strong><span class="kpi-meta">تسجيل لحظي بالاسكانر</span></div>' +
        '<div class="kpi-card"><span class="kpi-label">إجمالي التحصيل</span><strong class="kpi-value ltr-num">' + CP.formatEGP(k.totalCollected) + '</strong><span class="kpi-meta">عهدة الوردية: ' + CP.formatEGP(k.openShiftExpected) + '</span></div>' +
        '<div class="kpi-card"><span class="kpi-label">متأخرات مستحقة</span><strong class="kpi-value text-danger ltr-num">' + CP.formatEGP(k.overdueBalance) + '</strong><span class="kpi-meta">تظهر بتنبيه أحمر عند المسح</span></div>';
    }

    const recent = document.getElementById('dash-recent-activity');
    if (recent) {
      recent.innerHTML = (res.recentActivity || []).map((a) =>
        '<div class="stack-item">' +
          '<div><strong>' + CP.escapeHtml(a.action) + '</strong> <span class="text-muted">(' + CP.escapeHtml(a.username) + ')</span></div>' +
          '<span class="ltr-num text-muted" style="font-size:0.78rem;">' + CP.escapeHtml(String(a.created_at || '').slice(0, 19)) + '</span>' +
        '</div>'
      ).join('') || '<div class="text-muted">لا توجد حركات مسجلة بعد.</div>';
    }
  }

  let selectedPlanInSettings = 'pro';
  let overridesInSettings = {};

  function renderPackageSettings() {
    const t = appState.tenant;
    selectedPlanInSettings = t.plan;
    overridesInSettings = { ...(t.moduleOverrides || {}) };

    const planCards = document.getElementById('pkg-plan-cards');
    const overridesGrid = document.getElementById('pkg-module-overrides-grid');

    function redraw() {
      const planDefaults = new Set((appState.plans[selectedPlanInSettings]?.modules) || []);
      if (planCards) {
        planCards.innerHTML = Object.values(appState.plans).map((pl) => {
          const isCurrent = pl.key === selectedPlanInSettings;
          return '<div class="card" style="border-width:' + (isCurrent ? '2px' : '1px') + ';border-color:' + (isCurrent ? 'var(--brand-primary)' : 'var(--border-subtle)') + ';">' +
            '<div style="display:flex;justify-content:space-between;align-items:center;">' +
              '<strong>' + CP.escapeHtml(pl.nameAr) + '</strong>' +
              (isCurrent ? '<span class="badge badge-primary">محددة</span>' : '') +
            '</div>' +
            '<div class="kpi-value ltr-num" style="margin-block:0.5rem;">' + CP.formatEGP(pl.priceEgp) + '</div>' +
            '<button type="button" class="btn ' + (isCurrent ? 'btn-primary' : 'btn-secondary') + ' btn-sm" data-pick-plan="' + CP.escapeHtml(pl.key) + '">اختيار الباقة</button>' +
          '</div>';
        }).join('');
        planCards.querySelectorAll('[data-pick-plan]').forEach((btn) => {
          btn.addEventListener('click', () => {
            selectedPlanInSettings = btn.getAttribute('data-pick-plan');
            overridesInSettings = {};
            redraw();
          });
        });
      }

      if (overridesGrid) {
        overridesGrid.innerHTML = (appState.allModules || []).map((m) => {
          const checked = Object.prototype.hasOwnProperty.call(overridesInSettings, m.key)
            ? Boolean(overridesInSettings[m.key])
            : planDefaults.has(m.key);
          return '<label class="stack-item" style="cursor:pointer;">' +
            '<div><strong>' + CP.escapeHtml(m.nameAr) + '</strong><div class="text-muted" style="font-size:0.78rem;">' + CP.escapeHtml(m.descAr) + '</div></div>' +
            '<input type="checkbox" data-pkg-mod="' + CP.escapeHtml(m.key) + '" ' + (checked ? 'checked' : '') + ' style="width:18px;height:18px;min-height:18px;" />' +
          '</label>';
        }).join('');
        overridesGrid.querySelectorAll('[data-pkg-mod]').forEach((cb) => {
          cb.addEventListener('change', () => {
            overridesInSettings[cb.getAttribute('data-pkg-mod')] = cb.checked;
          });
        });
      }
    }

    redraw();
  }

  async function navigateTo(viewName) {
    closeMobileDrawer();
    const lockedBanner = document.getElementById('module-locked-banner');
    lockedBanner?.classList.add('hidden');

    const isCoreView = viewName === 'dashboard' || viewName === 'package_settings';
    if (!isCoreView && !appState.effectiveModules[viewName]) {
      lockedBanner?.classList.remove('hidden');
      CP.showToast('هذا الموديول غير مفعّل في باقتك الحالية — يمكنك تفعيله من إعدادات الباقة', 'warning');
      return;
    }

    appState.currentView = viewName;
    document.querySelectorAll('.view-section').forEach((sec) => {
      sec.classList.toggle('hidden', sec.id !== 'view-' + viewName);
    });
    document.querySelectorAll('#nav-list .nav-item-btn').forEach((btn) => {
      const active = btn.getAttribute('data-nav-view') === viewName;
      btn.classList.toggle('is-active', active);
      if (active) btn.setAttribute('aria-current', 'page');
      else btn.removeAttribute('aria-current');
    });

    try {
      if (viewName === 'dashboard') {
        await renderDashboard();
      } else if (viewName === 'package_settings') {
        renderPackageSettings();
      } else if (Mods[viewName] && typeof Mods[viewName].load === 'function') {
        await Mods[viewName].load();
      }
    } catch (err) {
      CP.showToast(err.message || 'تعذر تحميل القسم المطلوب', 'error');
    }
  }

  async function flushOfflineQueue() {
    const queue = CP.getOfflineQueue(slug);
    if (!queue.length) {
      CP.showToast('لا توجد عمليات معلقة في الطابور المحلي', 'info');
      return;
    }
    if (CP.isOfflineSimEnabled()) {
      CP.showToast('أغلق "وضع أوفلاين" أولاً لتتمكن من مزامنة العمليات مع الخادم', 'warning');
      return;
    }
    try {
      const res = await CP.apiFetch(apiBase + '/sync/batch', {
        method: 'POST',
        body: { operations: queue },
      });
      const results = res.results || [];
      const failed = [];
      let applied = 0;
      let dupes = 0;
      results.forEach((r, idx) => {
        if (r.status === 'APPLIED') applied++;
        else if (r.status === 'DUPLICATE_SYNC_OP') dupes++;
        else failed.push(queue[idx]);
      });
      CP.saveOfflineQueue(slug, failed);
      CP.showToast('تمت المزامنة: ' + applied + ' عملية جديدة، ' + dupes + ' مكررة متجاهلة', 'success');
      await navigateTo(appState.currentView);
    } catch (err) {
      CP.showToast(err.message || 'فشلت المزامنة — تأكد من الاتصال بالخادم', 'error');
    }
  }

  async function bootstrap() {
    setLoading(true);
    try {
      const res = await CP.apiFetch(apiBase + '/bootstrap');
      appState.tenant = res.tenant;
      appState.allModules = res.allModules || [];
      appState.plans = res.plans || {};
      appState.effectiveModules = res.tenant.effectiveModules || {};
      applyTenantHeader(res.tenant);

      const hintBox = document.getElementById('login-demo-hint');
      if (hintBox && res.demoHint) {
        const staffHtml = (res.demoHint.staffAccounts || [])
          .map((s) => '<span class="badge badge-neutral ltr-num" style="cursor:pointer;" data-fill-user="' + CP.escapeHtml(s.username) + '">' + CP.escapeHtml(s.username) + ' (' + CP.escapeHtml(s.roleAr) + ')</span>')
          .join(' ');
        hintBox.innerHTML =
          '<div><strong>بيانات الديمو (كلمة المرور <span class="ltr-num">' + CP.escapeHtml(res.demoHint.password) + '</span>):</strong></div>' +
          '<div style="display:flex;flex-wrap:wrap;gap:0.35rem;margin-top:0.4rem;">' + staffHtml + '</div>';
        hintBox.querySelectorAll('[data-fill-user]').forEach((chip) => {
          chip.addEventListener('click', () => {
            document.getElementById('login-username').value = chip.getAttribute('data-fill-user');
            document.getElementById('login-password').value = res.demoHint.password;
          });
        });
      }

      if (!res.authenticated) {
        authScreen?.classList.remove('hidden');
        workspaceShell?.classList.add('hidden');
        return;
      }

      appState.user = res.user;
      appState.branches = res.branches || [];
      appState.groups = res.groups || [];

      const userChip = document.getElementById('current-user-chip');
      if (userChip) userChip.textContent = res.user.full_name + ' (' + res.user.roleAr + ')';

      const brSelect = document.getElementById('branch-filter-select');
      if (brSelect) {
        const prev = brSelect.value;
        brSelect.innerHTML = '<option value="all">كل الفروع</option>' +
          appState.branches.map((b) => '<option value="' + Number(b.id) + '">' + CP.escapeHtml(b.name) + '</option>').join('');
        if (prev && (prev === 'all' || appState.branches.some((b) => String(b.id) === prev))) {
          brSelect.value = prev;
        }
      }

      applySidebarLockStates();
      CP.updateOfflineBadge(slug);
      CP.hydrateOfflineQueue?.(slug);
      Mods.cards?.init?.();
      Mods.cards?.refreshQueueBadge?.();

      authScreen?.classList.add('hidden');
      workspaceShell?.classList.remove('hidden');

      await navigateTo(appState.currentView || 'dashboard');
    } catch (err) {
      if (err && err.code === 'TENANT_SUSPENDED') {
        authScreen?.classList.remove('hidden');
        workspaceShell?.classList.add('hidden');
        const authCard = authScreen?.querySelector('.auth-card');
        if (authCard) {
          authCard.innerHTML =
            '<div role="alert" style="padding:1.25rem;border-radius:12px;background:var(--danger-bg);border:1px solid var(--danger-border);color:var(--danger);">' +
              '<h2 style="margin-bottom:0.45rem;font-size:1.12rem;">تم إيقاف الاشتراك مؤقتاً</h2>' +
              '<p style="margin-bottom:0.9rem;line-height:1.6;">' + CP.escapeHtml(err.message) + '</p>' +
              '<a href="/" class="btn btn-secondary btn-sm">العودة للصفحة الرئيسية</a>' +
            '</div>';
        }
        return;
      }
      CP.showToast(err.message || 'تعذر الاتصال بالسنتر', 'error');
    } finally {
      setLoading(false);
    }
  }

  // Event Wiring
  document.getElementById('login-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const username = document.getElementById('login-username').value.trim();
    const password = document.getElementById('login-password').value;
    try {
      await CP.apiFetch(apiBase + '/auth/login', {
        method: 'POST',
        body: { username, password },
      });
      CP.showToast('تم تسجيل الدخول بنجاح', 'success');
      await bootstrap();
    } catch (err) {
      CP.showToast(err.message || 'فشل تسجيل الدخول', 'error');
    }
  });

  document.getElementById('logout-btn')?.addEventListener('click', async () => {
    await CP.apiFetch(apiBase + '/auth/logout', { method: 'POST' }).catch(() => {});
    appState.user = null;
    await bootstrap();
  });

  document.querySelectorAll('[data-nav-view]').forEach((btn) => {
    btn.addEventListener('click', () => navigateTo(btn.getAttribute('data-nav-view')));
  });

  document.getElementById('dash-quick-scan-btn')?.addEventListener('click', () => navigateTo('attendance'));

  document.getElementById('branch-filter-select')?.addEventListener('change', () => {
    navigateTo(appState.currentView);
  });

  document.getElementById('sync-now-btn')?.addEventListener('click', flushOfflineQueue);

  document.getElementById('mobile-menu-btn')?.addEventListener('click', () => {
    sidebar?.classList.toggle('is-open');
    sidebarBackdrop?.classList.toggle('is-open');
  });
  sidebarBackdrop?.addEventListener('click', closeMobileDrawer);

  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => {
      btn.closest('.modal-backdrop')?.classList.add('hidden');
    });
  });

  document.getElementById('pkg-save-btn')?.addEventListener('click', async () => {
    try {
      await CP.apiFetch(apiBase + '/package', {
        method: 'PUT',
        body: {
          plan: selectedPlanInSettings,
          moduleOverrides: overridesInSettings,
        },
      });
      CP.showToast('تم حفظ وتطبيق إعدادات الباقة والموديولات بنجاح', 'success');
      await bootstrap();
    } catch (err) {
      CP.showToast(err.message || 'تعذر حفظ إعدادات الباقة', 'error');
    }
  });

  bootstrap();
})();
