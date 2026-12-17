(function () {
  const CP = window.CenterPro;
  CP.registerServiceWorker();

  const demoGrid = document.getElementById('landing-demo-grid');
  const form = document.getElementById('onboarding-form');
  const brandInput = document.getElementById('ob-brand-name');
  const slugInput = document.getElementById('ob-slug');
  const slugStatus = document.getElementById('ob-slug-status');
  const planSelect = document.getElementById('ob-plan-select');
  const moduleCheckboxes = Array.from(document.querySelectorAll('#ob-module-toggles input[data-module-key]'));
  const submitBtn = document.getElementById('ob-submit-btn');

  let planDefaults = {
    basic: ['students', 'attendance', 'exams', 'crm'],
    pro: ['students', 'attendance', 'exams', 'crm', 'billing', 'inventory', 'portal'],
    enterprise: [
      'students', 'attendance', 'exams', 'crm', 'billing', 'inventory',
      'portal', 'rooms', 'hr_shifts', 'branches', 'ai_insights', 'security_offline',
    ],
  };

  function syncPlanCheckboxes(planKey) {
    const enabled = new Set(planDefaults[planKey] || planDefaults.pro);
    moduleCheckboxes.forEach((cb) => {
      cb.checked = enabled.has(cb.getAttribute('data-module-key'));
    });
  }

  let slugTimer = null;
  let slugValid = false;

  async function checkSlugLive(raw) {
    const clean = String(raw || '').trim();
    if (!clean) {
      slugStatus.textContent = '';
      slugStatus.className = 'slug-status-pill';
      slugValid = false;
      return;
    }
    try {
      const res = await CP.apiFetch('/api/saas/slug-check?slug=' + encodeURIComponent(clean));
      slugValid = Boolean(res.available);
      slugStatus.className = 'slug-status-pill ' + (res.available ? 'is-ok' : 'is-err');
      slugStatus.textContent = (res.available ? '✓ ' : '✕ ') + res.reason + (res.normalizedSlug ? ' (/c/' + res.normalizedSlug + ')' : '');
    } catch {
      slugStatus.textContent = '';
    }
  }

  async function loadDemos() {
    try {
      const res = await CP.apiFetch('/api/saas/demos');
      if (res.plans) {
        Object.keys(res.plans).forEach((k) => {
          if (res.plans[k]?.modules) planDefaults[k] = res.plans[k].modules;
        });
      }
      syncPlanCheckboxes(planSelect.value);

      if (!demoGrid) return;
      demoGrid.innerHTML = '';
      (res.demos || []).forEach((demo) => {
        const card = document.createElement('article');
        card.className = 'demo-card';
        const initials = demo.brandName.slice(0, 2);
        card.innerHTML =
          '<div class="demo-card-head">' +
            '<div class="demo-avatar" style="background:' + CP.escapeHtml(demo.primaryColor) + ';">' + CP.escapeHtml(initials) + '</div>' +
            '<div>' +
              '<h3 class="demo-card-title">' + CP.escapeHtml(demo.brandName) + '</h3>' +
              '<div class="demo-card-meta">' + CP.escapeHtml(demo.subject) + '</div>' +
            '</div>' +
          '</div>' +
          '<div style="display:flex;align-items:center;justify-content:space-between;gap:0.5rem;flex-wrap:wrap;">' +
            '<span class="badge badge-primary">' + CP.escapeHtml(demo.planNameAr) + ' (' + CP.formatEGP(demo.priceEgp) + ')</span>' +
            '<span class="badge badge-neutral ltr-num">' + Number(demo.studentsCount) + ' طالب • ' + Number(demo.branchesCount) + ' فرع</span>' +
          '</div>' +
          '<div class="demo-creds-box">' +
            '<div><strong>دخول الإدارة:</strong> <span class="ltr-num">' + CP.escapeHtml(demo.demoCredentials.username) + ' / ' + CP.escapeHtml(demo.demoCredentials.password) + '</span></div>' +
            (demo.portalDemoStudent
              ? '<div><strong>بوابة الطالب:</strong> <span class="ltr-num">' + CP.escapeHtml(demo.portalDemoStudent.code) + ' / PIN: ' + CP.escapeHtml(demo.portalDemoStudent.pin) + '</span></div>'
              : '') +
          '</div>' +
          '<div class="demo-card-actions">' +
            '<a href="/c/' + encodeURIComponent(demo.slug) + '" class="btn btn-primary btn-sm" style="background:' + CP.escapeHtml(demo.primaryColor) + ';">فتح لوحة الإدارة</a>' +
            '<a href="/c/' + encodeURIComponent(demo.slug) + '/portal" class="btn btn-secondary btn-sm">بوابة الطالب</a>' +
          '</div>';
        demoGrid.appendChild(card);
      });
    } catch (err) {
      CP.showToast(err.message || 'تعذر تحميل النماذج التجريبية', 'error');
    }
  }

  document.querySelectorAll('[data-select-plan]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const plan = btn.getAttribute('data-select-plan');
      if (planSelect && plan) {
        planSelect.value = plan;
        syncPlanCheckboxes(plan);
      }
    });
  });

  if (planSelect) {
    planSelect.addEventListener('change', () => syncPlanCheckboxes(planSelect.value));
  }

  if (brandInput && slugInput) {
    brandInput.addEventListener('input', () => {
      if (!slugInput.dataset.touched) {
        const auto = brandInput.value
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '');
        if (auto.length >= 3) {
          slugInput.value = auto;
          clearTimeout(slugTimer);
          slugTimer = setTimeout(() => checkSlugLive(slugInput.value), 250);
        }
      }
    });

    slugInput.addEventListener('input', () => {
      slugInput.dataset.touched = '1';
      clearTimeout(slugTimer);
      slugTimer = setTimeout(() => checkSlugLive(slugInput.value), 250);
    });
  }

  if (form) {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const brandName = brandInput.value.trim();
      const slug = slugInput.value.trim();
      const subject = document.getElementById('ob-subject').value.trim();
      const whatsapp = document.getElementById('ob-whatsapp').value.trim();
      const primaryColor = document.getElementById('ob-primary-color').value;
      const accentColor = document.getElementById('ob-accent-color').value;
      const branches = document.getElementById('ob-branches').value.trim();
      const plan = planSelect.value;
      const ownerName = document.getElementById('ob-owner-name').value.trim();
      const ownerUsername = document.getElementById('ob-owner-username').value.trim();
      const ownerPassword = document.getElementById('ob-owner-password').value;

      if (!brandName || !slug || !ownerName || !ownerUsername || ownerPassword.length < 4) {
        CP.showToast('يرجى استكمال اسم السنتر والرابط المختصر وبيانات المدير (كلمة مرور 4 أحرف+)', 'error');
        return;
      }

      const moduleOverrides = {};
      moduleCheckboxes.forEach((cb) => {
        moduleOverrides[cb.getAttribute('data-module-key')] = cb.checked;
      });

      submitBtn.disabled = true;
      try {
        const res = await CP.apiFetch('/api/saas/register', {
          method: 'POST',
          body: {
            brandName,
            slug,
            subject,
            whatsapp,
            primaryColor,
            accentColor,
            branches,
            plan,
            moduleOverrides,
            ownerName,
            ownerUsername,
            ownerPassword,
          },
        });
        CP.showToast('تم إنشاء نظام سنترك بنجاح! جاري التحويل للوحة التحكم...', 'success');
        setTimeout(() => {
          window.location.href = res.redirectUrl || '/c/' + encodeURIComponent(res.tenant.slug);
        }, 450);
      } catch (err) {
        CP.showToast(err.message || 'تعذر إنشاء السنتر', 'error');
      } finally {
        submitBtn.disabled = false;
      }
    });
  }

  loadDemos();
})();
