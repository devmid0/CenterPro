(function () {
  const CP = window.CenterPro;
  const Mods = (window.CenterProModules = window.CenterProModules || {});

  let initialized = false;

  function renderBranches(branches) {
    const grid = document.getElementById('branches-comparison-grid');
    if (!grid) return;
    grid.innerHTML = (branches || []).map((b) =>
      '<div class="kpi-card">' +
        '<div style="display:flex;justify-content:space-between;align-items:center;">' +
          '<strong style="font-size:1.05rem;">' + CP.escapeHtml(b.name) + '</strong>' +
          '<span class="badge badge-primary ltr-num">' + Number(b.students_count) + ' طالب</span>' +
        '</div>' +
        '<div class="text-muted" style="font-size:0.82rem;">' + CP.escapeHtml(b.address || '') + ' • <span class="ltr-num">' + CP.escapeHtml(b.phone || '') + '</span></div>' +
        '<div class="kpi-value ltr-num" style="margin-top:0.35rem;">' + CP.formatEGP(b.total_collected) + '</div>' +
        '<div style="display:flex;justify-content:space-between;font-size:0.8rem;">' +
          '<span>' + Number(b.groups_count) + ' مجموعة • ' + Number(b.rooms_count) + ' قاعة</span>' +
          '<span class="text-danger ltr-num">متأخرات: ' + CP.formatEGP(b.overdue_balance) + '</span>' +
        '</div>' +
      '</div>'
    ).join('');
  }

  function init() {
    if (initialized) return;
    initialized = true;

    document.getElementById('branch-create-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const app = window.CenterProApp;
      try {
        await CP.apiFetch(app.apiBase + '/branches', {
          method: 'POST',
          body: {
            name: document.getElementById('br-name').value.trim(),
            address: document.getElementById('br-address').value.trim(),
            phone: document.getElementById('br-phone').value.trim(),
          },
        });
        CP.showToast('تمت إضافة الفرع الجديد بنجاح', 'success');
        document.getElementById('branch-create-form').reset();
        await app.refreshBootstrap();
        await load();
      } catch (err) {
        CP.showToast(err.message || 'تعذر إضافة الفرع', 'error');
      }
    });
  }

  async function load() {
    init();
    const app = window.CenterProApp;
    const res = await CP.apiFetch(app.apiBase + '/branches');
    renderBranches(res.branches || []);
  }

  Mods.branches = { load };
})();
