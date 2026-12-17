(function () {
  const CP = window.CenterPro;
  CP.registerServiceWorker();

  const STATUS_LABELS = {
    active: 'نشط',
    trial: 'تجريبي',
    past_due: 'متأخر السداد',
    suspended: 'موقوف',
  };

  const PAYMENT_METHOD_LABELS = {
    instapay: 'إنستا باي (InstaPay)',
    vodafone_cash: 'فودافون كاش',
    cash: 'نقدي (كاش)',
    bank_transfer: 'تحويل بنكي',
  };

  const AUDIT_ACTION_LABELS = {
    SUPERADMIN_LOGIN: 'تسجيل دخول مالك المنصة',
    SUPERADMIN_PASSWORD_CHANGED: 'تغيير كلمة مرور المالك',
    TENANT_CREATED_BY_ADMIN: 'إنشاء عميل جديد',
    TENANT_UPDATED_BY_ADMIN: 'تحديث بيانات واشتراك عميل',
    SUBSCRIPTION_PAYMENT_RECORDED: 'تسجيل دفعة اشتراك وتجديد',
    TENANT_IMPERSONATED: 'دخول مباشر للوحة سنتر',
    TENANT_DELETED: 'حذف سنتر نهائياً',
    TENANT_CSV_EXPORTED: 'تصدير دليل العملاء CSV',
  };

  const state = {
    admin: null,
    overview: null,
    tenantsById: new Map(),
    plans: {},
    modules: [],
    searchTimer: null,
    slugTouched: false,
  };

  // DOM References
  const loginScreen = document.getElementById('sa-login-screen');
  const loginForm = document.getElementById('sa-login-form');
  const usernameInput = document.getElementById('sa-username');
  const passwordInput = document.getElementById('sa-password');

  const shellEl = document.getElementById('sa-shell');
  const adminNameEl = document.getElementById('sa-admin-name');
  const kpiGrid = document.getElementById('sa-kpi-grid');
  const planBreakdownEl = document.getElementById('sa-plan-breakdown');
  const expiringListEl = document.getElementById('sa-expiring-list');
  const tenantsTbody = document.getElementById('sa-tenants-tbody');
  const paymentsTbody = document.getElementById('sa-payments-tbody');
  const auditTbody = document.getElementById('sa-audit-tbody');

  const searchInput = document.getElementById('sa-search');
  const filterPlan = document.getElementById('sa-filter-plan');
  const filterStatus = document.getElementById('sa-filter-status');
  const filterType = document.getElementById('sa-filter-type');

  const tabPaymentsBtn = document.getElementById('sa-tab-payments-btn');
  const tabAuditBtn = document.getElementById('sa-tab-audit-btn');
  const paymentsPanel = document.getElementById('sa-payments-panel');
  const auditPanel = document.getElementById('sa-audit-panel');

  // Modals
  const manageModal = document.getElementById('sa-manage-modal');
  const manageForm = document.getElementById('sa-manage-form');
  const paymentModal = document.getElementById('sa-payment-modal');
  const paymentForm = document.getElementById('sa-payment-form');
  const createModal = document.getElementById('sa-create-modal');
  const createForm = document.getElementById('sa-create-form');
  const deleteModal = document.getElementById('sa-delete-modal');
  const passwordModal = document.getElementById('sa-password-modal');
  const passwordForm = document.getElementById('sa-password-form');

  function openModal(modalEl) {
    if (!modalEl) return;
    modalEl.classList.remove('hidden');
  }

  function closeModal(modalEl) {
    if (!modalEl) return;
    modalEl.classList.add('hidden');
  }

  function closeAllModals() {
    document.querySelectorAll('.modal-backdrop').forEach((m) => m.classList.add('hidden'));
  }

  function formatWhatsAppUrl(phone, messageText) {
    let digits = String(phone || '').replace(/\D+/g, '');
    if (!digits) return '';
    if (digits.startsWith('01') && digits.length === 11) {
      digits = '2' + digits;
    } else if (digits.startsWith('0') && !digits.startsWith('00')) {
      digits = '20' + digits.slice(1);
    }
    return 'https://wa.me/' + encodeURIComponent(digits) + '?text=' + encodeURIComponent(messageText || '');
  }

  function formatDateShort(dateStr) {
    if (!dateStr) return 'غير محدد';
    return String(dateStr).slice(0, 10);
  }

  function setPlanCheckboxes(containerEl, planKey, overrides = null) {
    if (!containerEl) return;
    const planModules = new Set((state.plans[planKey]?.modules) || []);
    containerEl.querySelectorAll('input[type="checkbox"][data-sa-module]').forEach((cb) => {
      const modKey = cb.getAttribute('data-sa-module');
      if (overrides && Object.prototype.hasOwnProperty.call(overrides, modKey)) {
        cb.checked = Boolean(overrides[modKey]);
      } else {
        cb.checked = planModules.has(modKey);
      }
    });
  }

  function collectModuleOverrides(containerEl, planKey) {
    const planModules = new Set((state.plans[planKey]?.modules) || []);
    const overrides = {};
    if (!containerEl) return overrides;
    containerEl.querySelectorAll('input[type="checkbox"][data-sa-module]').forEach((cb) => {
      const modKey = cb.getAttribute('data-sa-module');
      const checked = Boolean(cb.checked);
      const isDefault = planModules.has(modKey);
      if (checked !== isDefault) {
        overrides[modKey] = checked;
      }
    });
    return overrides;
  }

  function showLoginView() {
    loginScreen?.classList.remove('hidden');
    shellEl?.classList.add('hidden');
  }

  function showShellView(admin) {
    state.admin = admin;
    if (adminNameEl) {
      adminNameEl.textContent = admin?.fullName || admin?.username || 'الألفي';
    }
    loginScreen?.classList.add('hidden');
    shellEl?.classList.remove('hidden');
  }

  function renderKpis(k) {
    if (!kpiGrid || !k) return;
    const realMrr = Number(k.realMrrEgp || 0);
    const mrrMeta = realMrr > 0
      ? 'السنوي المتوقع (ARR): ' + CP.formatEGP(k.arrEgp || 0)
      : 'العملاء الفعليون فقط • الديمو مستبعد';

    kpiGrid.innerHTML =
      '<article class="sa-kpi-card sa-kpi-card--accent">' +
        '<div class="sa-kpi-top">' +
          '<span class="sa-kpi-label">المشتركون الفعليون</span>' +
          '<span class="sa-kpi-icon" aria-hidden="true"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 21h18"/><path d="M5 21V7l8-4v18"/><path d="M19 21V11l-6-4"/></svg></span>' +
        '</div>' +
        '<strong class="sa-kpi-value ltr-num">' + Number(k.realTenants || 0) + '</strong>' +
        '<span class="sa-kpi-meta">+ ' + Number(k.demoTenants || 0) + ' نسخ تجريبية للعرض (غير محسوبة)</span>' +
      '</article>' +

      '<article class="sa-kpi-card">' +
        '<div class="sa-kpi-top">' +
          '<span class="sa-kpi-label">الدخل الشهري الفعلي (<span class="ltr-num">MRR</span>)</span>' +
          '<span class="sa-kpi-icon" aria-hidden="true"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="23 6 13.5 15.5 8.5 10.5 1 18"/><polyline points="17 6 23 6 23 12"/></svg></span>' +
        '</div>' +
        '<strong class="sa-kpi-value tabular">' + CP.formatEGP(realMrr) + '</strong>' +
        '<span class="sa-kpi-meta">' + CP.escapeHtml(mrrMeta) + '</span>' +
      '</article>' +

      '<article class="sa-kpi-card">' +
        '<div class="sa-kpi-top">' +
          '<span class="sa-kpi-label">التحصيل الفعلي</span>' +
          '<span class="sa-kpi-icon" aria-hidden="true"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="5" width="20" height="14" rx="2"/><line x1="2" y1="10" x2="22" y2="10"/></svg></span>' +
        '</div>' +
        '<strong class="sa-kpi-value tabular">' + CP.formatEGP(k.totalCollectedEgp || 0) + '</strong>' +
        '<span class="sa-kpi-meta">مدفوعات العملاء الفعليين فقط</span>' +
      '</article>' +

      '<article class="sa-kpi-card">' +
        '<div class="sa-kpi-top">' +
          '<span class="sa-kpi-label">طلاب العملاء الفعليين</span>' +
          '<span class="sa-kpi-icon" aria-hidden="true"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg></span>' +
        '</div>' +
        '<strong class="sa-kpi-value ltr-num">' + Number(k.totalStudents || 0) + '</strong>' +
        '<span class="sa-kpi-meta">' + Number(k.totalBranches || 0) + ' فرع فعلي • ' + Number(k.totalUsers || 0) + ' مستخدم</span>' +
      '</article>' +

      '<article class="sa-kpi-card sa-kpi-card--warn">' +
        '<div class="sa-kpi-top">' +
          '<span class="sa-kpi-label">اشتراكات قربت تنتهي</span>' +
          '<span class="sa-kpi-icon" aria-hidden="true"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg></span>' +
        '</div>' +
        '<strong class="sa-kpi-value ltr-num">' + Number(k.expiringSoonCount || 0) + '</strong>' +
        '<span class="sa-kpi-meta">موقوف: ' + Number(k.suspendedTenants || 0) + ' • متأخر: ' + Number(k.pastDueTenants || 0) + '</span>' +
      '</article>';
  }

  function renderPlanBreakdown(items) {
    if (!planBreakdownEl) return;
    if (!items || !items.length) {
      planBreakdownEl.innerHTML = '<div class="sa-empty-state">لا توجد بيانات باقات للعرض.</div>';
      return;
    }

    planBreakdownEl.innerHTML = items.map((p) => {
      const pct = Math.max(0, Math.min(100, Number(p.sharePct || 0)));
      return '<div class="sa-plan-row">' +
        '<div class="sa-plan-row-top">' +
          '<span class="sa-plan-name">' +
            '<span>' + CP.escapeHtml(p.nameAr) + '</span>' +
            '<span class="badge badge-neutral ltr-num">' + CP.formatEGP(p.priceEgp) + '</span>' +
          '</span>' +
          '<span class="sa-plan-numbers">' +
            '<span class="ltr-num">' + Number(p.count || 0) + ' سنتر</span>' +
            '<span>•</span>' +
            '<strong class="tabular">' + CP.formatEGP(p.mrrEgp || 0) + '</strong>' +
          '</span>' +
        '</div>' +
        '<div class="sa-plan-track">' +
          '<div class="sa-plan-fill sa-plan-fill--' + CP.escapeHtml(p.plan) + '" style="width:' + pct + '%;"></div>' +
        '</div>' +
        '<div class="sa-plan-foot">' +
          '<span>الحصة من دخل العملاء الفعليين</span>' +
          '<span class="ltr-num">' + pct + '%</span>' +
        '</div>' +
      '</div>';
    }).join('');
  }

  function renderExpiringList(items) {
    if (!expiringListEl) return;
    if (!items || !items.length) {
      expiringListEl.innerHTML = '<div class="sa-empty-state">كل الاشتراكات سارية ومستقرة خلال الـ 7 أيام القادمة.</div>';
      return;
    }

    expiringListEl.innerHTML = items.map((t) => {
      const waMsg = 'مرحباً إدارة ' + t.brandName + '، نذكركم بموعد تجديد اشتراك منصة سنتر برو (' + t.planNameAr + ') بقيمة ' + t.effectivePriceEgp + ' ج.م. تاريخ الانتهاء: ' + formatDateShort(t.subscriptionExpiresAt);
      const waUrl = formatWhatsAppUrl(t.whatsapp, waMsg);
      const statusLabel = STATUS_LABELS[t.subscriptionStatus] || t.subscriptionStatus;

      return '<div class="sa-expiring-item ' + (t.isOverdue ? 'is-overdue' : '') + '">' +
        '<div class="sa-expiring-info">' +
          '<strong>' + CP.escapeHtml(t.brandName) + ' <span class="badge badge-sm status-' + CP.escapeHtml(t.subscriptionStatus) + '">' + CP.escapeHtml(statusLabel) + '</span></strong>' +
          '<small>الرابط: <span class="ltr-num">' + CP.escapeHtml(t.slug) + '</span> • ينتهي: <span class="ltr-num">' + CP.escapeHtml(formatDateShort(t.subscriptionExpiresAt)) + '</span> • ' + CP.formatEGP(t.effectivePriceEgp) + '</small>' +
        '</div>' +
        '<div class="sa-expiring-actions">' +
          (waUrl
            ? '<a class="btn btn-whatsapp btn-sm" href="' + CP.escapeHtml(waUrl) + '" target="_blank" rel="noopener">واتساب</a>'
            : '') +
          '<button type="button" class="btn btn-primary btn-sm" data-sa-action="payment" data-tenant-id="' + Number(t.id) + '">تحصيل وتجديد</button>' +
        '</div>' +
      '</div>';
    }).join('');
  }

  function renderTenantsTable(tenants) {
    if (!tenantsTbody) return;
    if (!tenants || !tenants.length) {
      tenantsTbody.innerHTML = '<tr><td colspan="8" style="text-align:center;color:var(--text-muted);padding:1.5rem;">لا توجد نتائج مطابقة لمعايير البحث الحالية.</td></tr>';
      return;
    }

    tenantsTbody.innerHTML = tenants.map((t) => {
      const initial = String(t.brandName || 'CP').trim().slice(0, 2);
      const statusLabel = STATUS_LABELS[t.subscriptionStatus] || t.subscriptionStatus;
      const isSuspended = t.subscriptionStatus === 'suspended';
      const typeTag = t.isDemo
        ? '<span class="badge badge-neutral">ديمو — غير محسوب</span>'
        : '<span class="badge badge-primary">عميل فعلي</span>';
      const priceDisplay = t.isDemo
        ? '<span class="text-muted">غير محسوب</span>'
        : ('<strong>' + CP.formatEGP(t.effectivePriceEgp) + '</strong>' + (t.monthlyPriceEgp !== null ? '<div class="text-muted" style="font-size:0.74rem;">سعر خاص</div>' : ''));

      return '<tr>' +
        '<td>' +
          '<div class="sa-tenant-cell">' +
            '<div class="sa-tenant-swatch" style="background:' + CP.escapeHtml(t.primaryColor || '#0f766e') + ';">' + CP.escapeHtml(initial) + '</div>' +
            '<div class="sa-tenant-meta">' +
              '<span class="sa-tenant-name">' + CP.escapeHtml(t.brandName) + ' ' + typeTag + '</span>' +
              '<span class="sa-slug-pill">/c/' + CP.escapeHtml(t.slug) + ' • ' + Number(t.activeModulesCount || 0) + ' موديول</span>' +
            '</div>' +
          '</div>' +
        '</td>' +
        '<td><span class="badge badge-neutral">' + CP.escapeHtml(t.planNameAr) + '</span></td>' +
        '<td><span class="badge status-' + CP.escapeHtml(t.subscriptionStatus) + '" data-status="' + CP.escapeHtml(t.subscriptionStatus) + '">' + CP.escapeHtml(statusLabel) + '</span></td>' +
        '<td class="tabular">' + priceDisplay + '</td>' +
        '<td class="ltr-num">' + CP.escapeHtml(formatDateShort(t.subscriptionExpiresAt)) + '</td>' +
        '<td class="ltr-num">' + Number(t.studentsCount || 0) + ' / ' + Number(t.branchesCount || 0) + '</td>' +
        '<td class="ltr-num">' + CP.escapeHtml(t.whatsapp || '—') + '</td>' +
        '<td>' +
          '<div class="sa-row-actions">' +
            '<button type="button" class="btn btn-secondary btn-sm" data-sa-action="manage" data-tenant-id="' + Number(t.id) + '">تخصيص</button>' +
            (t.isDemo ? '' : '<button type="button" class="btn btn-primary btn-sm" data-sa-action="payment" data-tenant-id="' + Number(t.id) + '">دفعة</button>') +
            '<button type="button" class="btn btn-soft btn-sm" data-sa-action="impersonate" data-tenant-id="' + Number(t.id) + '"' + (isSuspended ? ' disabled title="فعّل الاشتراك أولاً للدخول"' : '') + '>دخول للسنتر</button>' +
            '<button type="button" class="btn ' + (isSuspended ? 'btn-accent' : 'btn-secondary') + ' btn-sm" data-sa-action="toggle-status" data-tenant-id="' + Number(t.id) + '">' + (isSuspended ? 'تفعيل' : 'إيقاف') + '</button>' +
            '<button type="button" class="btn btn-ghost btn-sm text-danger" data-sa-action="delete" data-tenant-id="' + Number(t.id) + '">حذف</button>' +
          '</div>' +
        '</td>' +
      '</tr>';
    }).join('');
  }

  function renderPaymentsTable(payments) {
    if (!paymentsTbody) return;
    if (!payments || !payments.length) {
      paymentsTbody.innerHTML = '<tr><td colspan="7" style="text-align:center;color:var(--text-muted);padding:1.4rem;">لا توجد مدفوعات اشتراك فعلية حتى الآن — النسخ التجريبية مستبعدة.</td></tr>';
      return;
    }

    paymentsTbody.innerHTML = payments.map((p) => {
      const methodLabel = PAYMENT_METHOD_LABELS[p.paymentMethod] || p.paymentMethod;
      return '<tr>' +
        '<td class="ltr-num">' + CP.escapeHtml(String(p.paidAt || '').slice(0, 16)) + '</td>' +
        '<td><strong>' + CP.escapeHtml(p.tenantBrandName) + '</strong> <span class="sa-slug-pill">(' + CP.escapeHtml(p.tenantSlug) + ')</span></td>' +
        '<td><span class="badge badge-neutral">' + CP.escapeHtml(p.planNameAr || p.plan) + '</span></td>' +
        '<td class="tabular"><strong>' + CP.formatEGP(p.amountEgp) + '</strong></td>' +
        '<td class="ltr-num">' + Number(p.periodMonths || 1) + ' شهر</td>' +
        '<td>' + CP.escapeHtml(methodLabel) + '</td>' +
        '<td>' + CP.escapeHtml(p.notes || '—') + '</td>' +
      '</tr>';
    }).join('');
  }

  function renderAuditTable(logs) {
    if (!auditTbody) return;
    if (!logs || !logs.length) {
      auditTbody.innerHTML = '<tr><td colspan="5" style="text-align:center;color:var(--text-muted);padding:1.4rem;">لا توجد حركات مسجلة في سجل مالك المنصة بعد.</td></tr>';
      return;
    }

    auditTbody.innerHTML = logs.map((l) => {
      const actionLabel = AUDIT_ACTION_LABELS[l.action] || l.action;
      const detailsText = l.details && Object.keys(l.details).length > 0 ? JSON.stringify(l.details) : '—';
      return '<tr>' +
        '<td class="ltr-num">' + CP.escapeHtml(String(l.createdAt || '').slice(0, 19)) + '</td>' +
        '<td><span class="badge badge-neutral ltr-num">' + CP.escapeHtml(l.adminUsername) + '</span></td>' +
        '<td><strong>' + CP.escapeHtml(actionLabel) + '</strong></td>' +
        '<td class="ltr-num">' + CP.escapeHtml(l.targetSlug || '—') + '</td>' +
        '<td><code style="font-size:0.75rem;">' + CP.escapeHtml(detailsText) + '</code></td>' +
      '</tr>';
    }).join('');
  }

  async function loadOverview() {
    const params = new URLSearchParams();
    const q = searchInput?.value.trim() || '';
    const plan = filterPlan?.value || 'all';
    const status = filterStatus?.value || 'all';
    const type = filterType?.value || 'all';

    if (q) params.set('q', q);
    if (plan !== 'all') params.set('plan', plan);
    if (status !== 'all') params.set('status', status);
    if (type !== 'all') params.set('type', type);

    const qs = params.toString();
    const data = await CP.apiFetch('/api/superadmin/overview' + (qs ? '?' + qs : ''));
    state.overview = data;
    state.plans = data.plans || {};
    state.modules = data.modules || [];

    state.tenantsById.clear();
    (data.tenants || []).forEach((t) => state.tenantsById.set(Number(t.id), t));
    (data.expiringSoon || []).forEach((t) => {
      if (!state.tenantsById.has(Number(t.id))) state.tenantsById.set(Number(t.id), t);
    });

    renderKpis(data.kpis);
    renderPlanBreakdown(data.planBreakdown || []);
    renderExpiringList(data.expiringSoon || []);
    renderTenantsTable(data.tenants || []);
    renderPaymentsTable(data.recentPayments || []);
    renderAuditTable(data.auditLogs || []);
  }

  function openManageModal(tenantId) {
    const t = state.tenantsById.get(Number(tenantId));
    if (!t) return;

    document.getElementById('sa-m-tenant-id').value = String(t.id);
    document.getElementById('sa-m-brand').value = t.brandName || '';
    document.getElementById('sa-m-whatsapp').value = t.whatsapp || '';
    document.getElementById('sa-m-primary').value = t.primaryColor || '#0f766e';
    document.getElementById('sa-m-accent').value = t.accentColor || '#d97706';
    document.getElementById('sa-m-plan').value = t.plan || 'pro';
    document.getElementById('sa-m-status').value = t.subscriptionStatus || 'active';

    const priceEl = document.getElementById('sa-m-price');
    priceEl.value = t.monthlyPriceEgp !== null && t.monthlyPriceEgp !== undefined ? String(t.monthlyPriceEgp) : '';
    priceEl.placeholder = String(state.plans[t.plan]?.priceEgp || 750);

    document.getElementById('sa-m-expires').value = formatDateShort(t.subscriptionExpiresAt) === 'غير محدد'
      ? ''
      : formatDateShort(t.subscriptionExpiresAt);
    document.getElementById('sa-m-notes').value = t.adminNotes || '';

    setPlanCheckboxes(document.getElementById('sa-m-modules-grid'), t.plan, t.moduleOverrides || {});
    openModal(manageModal);
  }

  function syncPaymentSuggestedAmount() {
    const tid = Number(document.getElementById('sa-p-tenant-id').value);
    const t = state.tenantsById.get(tid);
    const planKey = document.getElementById('sa-p-plan').value || (t ? t.plan : 'pro');
    const months = Math.max(1, Number(document.getElementById('sa-p-months').value || 1));
    const unitPrice = t && t.monthlyPriceEgp !== null && t.monthlyPriceEgp !== undefined && planKey === t.plan
      ? Number(t.monthlyPriceEgp)
      : Number(state.plans[planKey]?.priceEgp || 750);
    document.getElementById('sa-p-amount').value = String(unitPrice * months);
  }

  function openPaymentModal(tenantId) {
    const t = state.tenantsById.get(Number(tenantId));
    if (!t) return;

    document.getElementById('sa-p-tenant-id').value = String(t.id);
    document.getElementById('sa-p-tenant-label').textContent = t.brandName + ' (' + t.slug + ')';
    document.getElementById('sa-p-months').value = '1';
    document.getElementById('sa-p-plan').value = t.plan || 'pro';
    document.getElementById('sa-p-method').value = 'instapay';
    document.getElementById('sa-p-notes').value = '';
    syncPaymentSuggestedAmount();
    openModal(paymentModal);
  }

  function openCreateModal() {
    createForm?.reset();
    state.slugTouched = false;
    document.getElementById('sa-c-primary').value = '#0f766e';
    document.getElementById('sa-c-accent').value = '#d97706';
    document.getElementById('sa-c-branches').value = 'الفرع الرئيسي';
    document.getElementById('sa-c-plan').value = 'pro';
    document.getElementById('sa-c-status').value = 'active';
    document.getElementById('sa-c-price').value = String(state.plans.pro?.priceEgp || 750);
    document.getElementById('sa-c-months').value = '1';
    document.getElementById('sa-c-owner-user').value = 'admin';
    document.getElementById('sa-c-record-payment').checked = true;
    setPlanCheckboxes(document.getElementById('sa-c-modules-grid'), 'pro');
    openModal(createModal);
  }

  function openDeleteModal(tenantId) {
    const t = state.tenantsById.get(Number(tenantId));
    if (!t) return;
    document.getElementById('sa-d-tenant-id').value = String(t.id);
    document.getElementById('sa-d-tenant-name').textContent = t.brandName + ' (' + t.slug + ')';
    openModal(deleteModal);
  }

  async function handleTenantAction(action, tenantId) {
    const t = state.tenantsById.get(Number(tenantId));
    if (!t) return;

    if (action === 'manage') {
      openManageModal(tenantId);
      return;
    }
    if (action === 'payment') {
      openPaymentModal(tenantId);
      return;
    }
    if (action === 'delete') {
      openDeleteModal(tenantId);
      return;
    }
    if (action === 'toggle-status') {
      const nextStatus = t.subscriptionStatus === 'suspended' ? 'active' : 'suspended';
      try {
        await CP.apiFetch('/api/superadmin/tenants/' + encodeURIComponent(t.id), {
          method: 'PATCH',
          body: { subscriptionStatus: nextStatus },
        });
        CP.showToast(
          nextStatus === 'suspended'
            ? 'تم إيقاف اشتراك ' + t.brandName + ' مؤقتاً'
            : 'تم إعادة تفعيل اشتراك ' + t.brandName + ' بنجاح',
          'success'
        );
        await loadOverview();
      } catch (err) {
        CP.showToast(err.message || 'تعذر تحديث حالة الاشتراك', 'error');
      }
      return;
    }
    if (action === 'impersonate') {
      try {
        const res = await CP.apiFetch('/api/superadmin/tenants/' + encodeURIComponent(t.id) + '/impersonate', {
          method: 'POST',
        });
        CP.showToast('جاري الدخول إلى لوحة ' + t.brandName + '...', 'success');
        window.location.assign(res.redirectUrl || '/c/' + encodeURIComponent(t.slug));
      } catch (err) {
        CP.showToast(err.message || 'تعذر الدخول إلى مساحة السنتر', 'error');
      }
    }
  }

  function switchTab(tabName) {
    const isPayments = tabName === 'payments';
    tabPaymentsBtn?.classList.toggle('is-active', isPayments);
    tabPaymentsBtn?.setAttribute('aria-selected', isPayments ? 'true' : 'false');
    tabAuditBtn?.classList.toggle('is-active', !isPayments);
    tabAuditBtn?.setAttribute('aria-selected', !isPayments ? 'true' : 'false');
    paymentsPanel?.classList.toggle('hidden', !isPayments);
    auditPanel?.classList.toggle('hidden', isPayments);
  }

  async function bootstrap() {
    try {
      const me = await CP.apiFetch('/api/superadmin/me');
      if (!me.authenticated) {
        showLoginView();
        return;
      }
      showShellView(me.admin);
      await loadOverview();
    } catch (err) {
      if (err && err.status === 401) {
        showLoginView();
        return;
      }
      CP.showToast(err.message || 'تعذر تحميل لوحة تحكم مالك المنصة', 'error');
    }
  }

  // ========================================================================
  // Event Wiring
  // ========================================================================
  loginForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const username = usernameInput?.value.trim() || '';
    const password = passwordInput?.value || '';
    try {
      const res = await CP.apiFetch('/api/superadmin/login', {
        method: 'POST',
        body: { username, password },
      });
      CP.showToast('مرحباً بك في مركز قيادة سنتر برو', 'success');
      showShellView(res.admin);
      await loadOverview();
    } catch (err) {
      CP.showToast(err.message || 'بيانات الدخول غير صحيحة', 'error');
    }
  });

  document.getElementById('sa-logout-btn')?.addEventListener('click', async () => {
    await CP.apiFetch('/api/superadmin/logout', { method: 'POST' }).catch(() => {});
    state.admin = null;
    state.overview = null;
    showLoginView();
    CP.showToast('تم تسجيل الخروج بنجاح', 'info');
  });

  document.getElementById('sa-new-client-btn')?.addEventListener('click', openCreateModal);

  document.getElementById('sa-export-csv-btn')?.addEventListener('click', () => {
    window.location.assign('/api/superadmin/export/csv');
  });

  document.getElementById('sa-change-pass-btn')?.addEventListener('click', () => {
    passwordForm?.reset();
    openModal(passwordModal);
  });

  // Filters
  searchInput?.addEventListener('input', () => {
    clearTimeout(state.searchTimer);
    state.searchTimer = setTimeout(() => {
      loadOverview().catch((err) => CP.showToast(err.message || 'تعذر البحث', 'error'));
    }, 220);
  });

  [filterPlan, filterStatus, filterType].forEach((sel) => {
    sel?.addEventListener('change', () => {
      loadOverview().catch((err) => CP.showToast(err.message || 'تعذر تطبيق الفلتر', 'error'));
    });
  });

  // Tabs
  tabPaymentsBtn?.addEventListener('click', () => switchTab('payments'));
  tabAuditBtn?.addEventListener('click', () => switchTab('audit'));

  // Delegated row actions on Tenants table & Expiring list
  tenantsTbody?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-sa-action]');
    if (!btn) return;
    handleTenantAction(btn.getAttribute('data-sa-action'), btn.getAttribute('data-tenant-id'));
  });

  expiringListEl?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-sa-action]');
    if (!btn) return;
    handleTenantAction(btn.getAttribute('data-sa-action'), btn.getAttribute('data-tenant-id'));
  });

  // Modal Close Controls
  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => closeModal(btn.closest('.modal-backdrop')));
  });

  document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) closeModal(backdrop);
    });
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeAllModals();
  });

  // Manage Tenant Modal Submit & Plan Change
  document.getElementById('sa-m-plan')?.addEventListener('change', (e) => {
    const planKey = e.target.value;
    setPlanCheckboxes(document.getElementById('sa-m-modules-grid'), planKey);
    const priceEl = document.getElementById('sa-m-price');
    if (priceEl) {
      priceEl.placeholder = String(state.plans[planKey]?.priceEgp || 750);
    }
  });

  manageForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const tenantId = document.getElementById('sa-m-tenant-id').value;
    const plan = document.getElementById('sa-m-plan').value;
    const priceVal = document.getElementById('sa-m-price').value.trim();

    const payload = {
      brandName: document.getElementById('sa-m-brand').value.trim(),
      whatsapp: document.getElementById('sa-m-whatsapp').value.trim(),
      primaryColor: document.getElementById('sa-m-primary').value,
      accentColor: document.getElementById('sa-m-accent').value,
      plan,
      subscriptionStatus: document.getElementById('sa-m-status').value,
      monthlyPriceEgp: priceVal === '' ? null : Number(priceVal),
      subscriptionExpiresAt: document.getElementById('sa-m-expires').value || null,
      adminNotes: document.getElementById('sa-m-notes').value.trim(),
      moduleOverrides: collectModuleOverrides(document.getElementById('sa-m-modules-grid'), plan),
    };

    try {
      await CP.apiFetch('/api/superadmin/tenants/' + encodeURIComponent(tenantId), {
        method: 'PATCH',
        body: payload,
      });
      closeModal(manageModal);
      CP.showToast('تم حفظ تعديلات السنتر والصلاحيات بنجاح', 'success');
      await loadOverview();
    } catch (err) {
      CP.showToast(err.message || 'تعذر حفظ التعديلات', 'error');
    }
  });

  // Payment Modal Submit & Auto-Amount
  document.getElementById('sa-p-plan')?.addEventListener('change', syncPaymentSuggestedAmount);
  document.getElementById('sa-p-months')?.addEventListener('input', syncPaymentSuggestedAmount);

  paymentForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const tenantId = document.getElementById('sa-p-tenant-id').value;
    const payload = {
      amountEgp: Number(document.getElementById('sa-p-amount').value),
      periodMonths: Number(document.getElementById('sa-p-months').value || 1),
      plan: document.getElementById('sa-p-plan').value,
      paymentMethod: document.getElementById('sa-p-method').value,
      notes: document.getElementById('sa-p-notes').value.trim(),
    };

    try {
      await CP.apiFetch('/api/superadmin/tenants/' + encodeURIComponent(tenantId) + '/payments', {
        method: 'POST',
        body: payload,
      });
      closeModal(paymentModal);
      CP.showToast('تم تسجيل الدفعة وتجديد الاشتراك بنجاح', 'success');
      await loadOverview();
    } catch (err) {
      CP.showToast(err.message || 'تعذر تسجيل دفعة الاشتراك', 'error');
    }
  });

  // Create Tenant Modal
  document.getElementById('sa-c-slug')?.addEventListener('input', () => {
    state.slugTouched = true;
  });

  document.getElementById('sa-c-brand')?.addEventListener('input', (e) => {
    if (state.slugTouched) return;
    const slugEl = document.getElementById('sa-c-slug');
    if (!slugEl) return;
    const ascii = String(e.target.value || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-+|-+$/g, '');
    if (ascii.length >= 3) slugEl.value = ascii;
  });

  document.getElementById('sa-c-plan')?.addEventListener('change', (e) => {
    const planKey = e.target.value;
    const priceEl = document.getElementById('sa-c-price');
    if (priceEl) priceEl.value = String(state.plans[planKey]?.priceEgp || 750);
    setPlanCheckboxes(document.getElementById('sa-c-modules-grid'), planKey);
  });

  createForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const plan = document.getElementById('sa-c-plan').value;
    const priceRaw = document.getElementById('sa-c-price').value.trim();

    const payload = {
      brandName: document.getElementById('sa-c-brand').value.trim(),
      slug: document.getElementById('sa-c-slug').value.trim(),
      subject: document.getElementById('sa-c-subject').value.trim(),
      whatsapp: document.getElementById('sa-c-whatsapp').value.trim(),
      primaryColor: document.getElementById('sa-c-primary').value,
      accentColor: document.getElementById('sa-c-accent').value,
      branches: document.getElementById('sa-c-branches').value.trim(),
      plan,
      subscriptionStatus: document.getElementById('sa-c-status').value,
      monthlyPriceEgp: priceRaw === '' ? null : Number(priceRaw),
      periodMonths: Number(document.getElementById('sa-c-months').value || 1),
      recordInitialPayment: Boolean(document.getElementById('sa-c-record-payment').checked),
      ownerName: document.getElementById('sa-c-owner-name').value.trim(),
      ownerUsername: document.getElementById('sa-c-owner-user').value.trim(),
      ownerPassword: document.getElementById('sa-c-owner-pass').value,
      adminNotes: document.getElementById('sa-c-notes').value.trim(),
      moduleOverrides: collectModuleOverrides(document.getElementById('sa-c-modules-grid'), plan),
    };

    try {
      await CP.apiFetch('/api/superadmin/tenants', {
        method: 'POST',
        body: payload,
      });
      closeModal(createModal);
      CP.showToast('تم إنشاء السنتر وتفعيل حسابه بنجاح', 'success');
      await loadOverview();
    } catch (err) {
      CP.showToast(err.message || 'تعذر إنشاء السنتر الجديد', 'error');
    }
  });

  // Delete Tenant Modal
  document.getElementById('sa-delete-confirm-btn')?.addEventListener('click', async () => {
    const tenantId = document.getElementById('sa-d-tenant-id').value;
    if (!tenantId) return;
    try {
      await CP.apiFetch('/api/superadmin/tenants/' + encodeURIComponent(tenantId), {
        method: 'DELETE',
      });
      closeModal(deleteModal);
      CP.showToast('تم حذف السنتر وجميع بياناته نهائياً', 'success');
      await loadOverview();
    } catch (err) {
      CP.showToast(err.message || 'تعذر حذف السنتر', 'error');
    }
  });

  // Change Founder Password Modal
  passwordForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const currentPassword = document.getElementById('sa-old-pass').value;
    const newPassword = document.getElementById('sa-new-pass').value;
    try {
      await CP.apiFetch('/api/superadmin/password', {
        method: 'POST',
        body: { currentPassword, newPassword },
      });
      closeModal(passwordModal);
      passwordForm.reset();
      CP.showToast('تم تحديث كلمة مرور مالك المنصة بنجاح', 'success');
    } catch (err) {
      CP.showToast(err.message || 'تعذر تحديث كلمة المرور', 'error');
    }
  });

  bootstrap();
})();
