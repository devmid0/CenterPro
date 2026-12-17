(function () {
  const CP = window.CenterPro;
  const Mods = (window.CenterProModules = window.CenterProModules || {});

  let initialized = false;
  const DAYS_AR = [
    ['sat', 'السبت'],
    ['sun', 'الأحد'],
    ['mon', 'الإثنين'],
    ['tue', 'الثلاثاء'],
    ['wed', 'الأربعاء'],
    ['thu', 'الخميس'],
    ['fri', 'الجمعة'],
  ];

  function renderRoomsOverview(data) {
    const rooms = data.rooms || [];
    const groups = data.groups || [];
    const slots = data.slots || [];
    const instructors = data.instructors || [];

    const roomOpts = rooms.map((r) => '<option value="' + Number(r.id) + '">' + CP.escapeHtml(r.name + ' (سعة ' + r.capacity + ')') + '</option>').join('');
    const instOpts = instructors.map((u) => '<option value="' + Number(u.id) + '">' + CP.escapeHtml(u.full_name) + '</option>').join('');
    const grpOpts = groups.map((g) => '<option value="' + Number(g.id) + '">' + CP.escapeHtml(g.name) + '</option>').join('');

    const grpRoomSel = document.getElementById('grp-room-id');
    const slotRoomSel = document.getElementById('slot-room-id');
    const grpInstSel = document.getElementById('grp-instructor-id');
    const slotInstSel = document.getElementById('slot-instructor-id');
    const slotGrpSel = document.getElementById('slot-group-id');

    if (grpRoomSel) grpRoomSel.innerHTML = roomOpts;
    if (slotRoomSel) slotRoomSel.innerHTML = roomOpts;
    if (grpInstSel) grpInstSel.innerHTML = instOpts;
    if (slotInstSel) slotInstSel.innerHTML = instOpts;
    if (slotGrpSel) slotGrpSel.innerHTML = grpOpts;

    const capGrid = document.getElementById('rooms-capacity-grid');
    if (capGrid) {
      capGrid.innerHTML = groups.map((g) => {
        const cap = g.room_capacity ? Math.min(Number(g.room_capacity), Number(g.max_capacity)) : Number(g.max_capacity);
        const enrolled = Number(g.enrolled_count || 0);
        const pct = cap > 0 ? Math.min(100, Math.round((enrolled / cap) * 100)) : 0;
        return '<div class="room-cap-card">' +
          '<strong>' + CP.escapeHtml(g.name) + '</strong>' +
          '<div class="text-muted" style="font-size:0.8rem;">' + CP.escapeHtml((g.room_name || 'بدون قاعة') + ' • ' + (g.instructor_name || '')) + '</div>' +
          '<div class="cap-bar-track"><div class="cap-bar-fill" style="width:' + pct + '%;"></div></div>' +
          '<div class="ltr-num" style="font-size:0.8rem;font-weight:700;">' + enrolled + ' / ' + cap + ' طالب (' + pct + '%)</div>' +
        '</div>';
      }).join('') || '<div class="text-muted">لا توجد مجموعات مسجلة.</div>';
    }

    const ttGrid = document.getElementById('timetable-grid');
    if (ttGrid) {
      ttGrid.innerHTML = DAYS_AR.map(([dayKey, dayName]) => {
        const daySlots = slots.filter((s) => s.day_of_week === dayKey);
        return '<div class="timetable-day-col">' +
          '<div class="timetable-day-title">' + dayName + '</div>' +
          (daySlots.length
            ? daySlots.map((s) =>
                '<div class="timetable-slot-card">' +
                  '<div class="ltr-num" style="font-weight:800;">' + CP.escapeHtml(s.start_time) + ' - ' + CP.escapeHtml(s.end_time) + '</div>' +
                  '<div><strong>' + CP.escapeHtml(s.group_name) + '</strong></div>' +
                  '<div class="text-muted">' + CP.escapeHtml(s.room_name + ' • ' + s.instructor_name) + '</div>' +
                '</div>'
              ).join('')
            : '<div class="text-muted" style="font-size:0.78rem;">لا توجد حصص</div>') +
        '</div>';
      }).join('');
    }
  }

  function init() {
    if (initialized) return;
    initialized = true;

    document.getElementById('room-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const app = window.CenterProApp;
      try {
        await CP.apiFetch(app.apiBase + '/rooms', {
          method: 'POST',
          body: {
            branchId: app.branchId() !== 'all' ? Number(app.branchId()) : undefined,
            name: document.getElementById('room-name').value.trim(),
            capacity: Number(document.getElementById('room-capacity').value),
            floor: document.getElementById('room-floor').value.trim(),
            equipment: document.getElementById('room-equipment').value.trim(),
          },
        });
        CP.showToast('تم حفظ القاعة بنجاح', 'success');
        document.getElementById('room-form').reset();
        await load();
      } catch (err) {
        CP.showToast(err.message || 'تعذر حفظ القاعة', 'error');
      }
    });

    document.getElementById('group-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const app = window.CenterProApp;
      try {
        await CP.apiFetch(app.apiBase + '/rooms/groups', {
          method: 'POST',
          body: {
            name: document.getElementById('grp-name').value.trim(),
            roomId: document.getElementById('grp-room-id').value ? Number(document.getElementById('grp-room-id').value) : null,
            instructorId: Number(document.getElementById('grp-instructor-id').value),
            grade: document.getElementById('grp-grade').value.trim(),
            maxCapacity: Number(document.getElementById('grp-max-cap').value),
            monthlyFee: Number(document.getElementById('grp-monthly-fee').value),
          },
        });
        CP.showToast('تم إنشاء المجموعة بنجاح', 'success');
        document.getElementById('group-form').reset();
        await app.refreshBootstrap();
        await load();
      } catch (err) {
        CP.showToast(err.message || 'تعذر إنشاء المجموعة', 'error');
      }
    });

    document.getElementById('slot-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const app = window.CenterProApp;
      try {
        await CP.apiFetch(app.apiBase + '/rooms/slots', {
          method: 'POST',
          body: {
            groupId: Number(document.getElementById('slot-group-id').value),
            roomId: Number(document.getElementById('slot-room-id').value),
            instructorId: Number(document.getElementById('slot-instructor-id').value),
            dayOfWeek: document.getElementById('slot-day').value,
            startTime: document.getElementById('slot-start').value,
            endTime: document.getElementById('slot-end').value,
          },
        });
        CP.showToast('تم تسكين الموعد بالجدول بنجاح', 'success');
        await load();
      } catch (err) {
        CP.showToast(err.message || 'تعارض في المواعيد', 'error');
      }
    });
  }

  async function load() {
    init();
    const app = window.CenterProApp;
    const res = await CP.apiFetch(app.apiBase + '/rooms/overview?branchId=' + encodeURIComponent(app.branchId()));
    renderRoomsOverview(res);
  }

  Mods.rooms = { load };
})();
