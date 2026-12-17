import { HttpError } from '../security/rbac.js';
import { formatTimeMinutes } from '../security/sanitize.js';

export function getGroupCapacityInfo(db, tenantId, groupId) {
  const group = db.prepare(`
    SELECT g.*, r.capacity AS room_capacity, r.name AS room_name
    FROM groups g
    LEFT JOIN rooms r ON r.id = g.room_id AND r.tenant_id = g.tenant_id
    WHERE g.id = ? AND g.tenant_id = ?
  `).get(groupId, tenantId);
  if (!group) {
    throw new HttpError(404, 'GROUP_NOT_FOUND', 'المجموعة غير موجودة');
  }
  const effectiveCap = group.room_capacity
    ? Math.min(Number(group.room_capacity), Number(group.max_capacity))
    : Number(group.max_capacity);
  const row = db.prepare(`
    SELECT COUNT(*) AS cnt
    FROM students
    WHERE tenant_id = ? AND group_id = ? AND status != 'dropped'
  `).get(tenantId, groupId);
  return {
    group,
    enrolledCount: Number(row?.cnt || 0),
    effectiveCapacity: effectiveCap,
  };
}

export function assertGroupCapacity(db, tenantId, groupId, excludeStudentId = null) {
  const info = getGroupCapacityInfo(db, tenantId, groupId);
  let count = info.enrolledCount;
  if (excludeStudentId) {
    const existing = db.prepare(`
      SELECT id FROM students WHERE id = ? AND tenant_id = ? AND group_id = ? AND status != 'dropped'
    `).get(excludeStudentId, tenantId, groupId);
    if (existing) {
      count = Math.max(0, count - 1);
    }
  }
  if (count >= info.effectiveCapacity) {
    throw new HttpError(
      409,
      'ROOM_FULL',
      `القاعة / المجموعة مكتملة (${count}/${info.effectiveCapacity} طالب) — لا يمكن إضافة طالب جديد`,
      { groupId, enrolledCount: count, effectiveCapacity: info.effectiveCapacity }
    );
  }
  return info;
}

export function assertSlotNoConflict(db, tenantId, {
  branchId,
  roomId,
  instructorId,
  grade,
  dayOfWeek,
  startTime,
  endTime,
  excludeSlotId = null,
}) {
  const startMin = formatTimeMinutes(startTime);
  const endMin = formatTimeMinutes(endTime);
  if (startMin === null || endMin === null || startMin >= endMin) {
    throw new HttpError(400, 'INVALID_TIME_RANGE', 'توقيت الحصة غير صالح (يجب أن يكون وقت البداية قبل النهاية)');
  }

  const validDays = new Set(['sat', 'sun', 'mon', 'tue', 'wed', 'thu', 'fri']);
  if (!validDays.has(dayOfWeek)) {
    throw new HttpError(400, 'INVALID_DAY', 'يوم الأسبوع غير صالح');
  }

  const existing = db.prepare(`
    SELECT s.*, g.name AS group_name, r.name AS room_name, u.full_name AS instructor_name
    FROM schedule_slots s
    LEFT JOIN groups g ON g.id = s.group_id
    LEFT JOIN rooms r ON r.id = s.room_id
    LEFT JOIN users u ON u.id = s.instructor_id
    WHERE s.tenant_id = ? AND s.day_of_week = ?
  `).all(tenantId, dayOfWeek);

  for (const slot of existing) {
    if (excludeSlotId && Number(slot.id) === Number(excludeSlotId)) continue;
    const sMin = formatTimeMinutes(slot.start_time);
    const eMin = formatTimeMinutes(slot.end_time);
    if (sMin === null || eMin === null) continue;
    const overlaps = startMin < eMin && endMin > sMin;
    if (!overlaps) continue;

    if (Number(slot.room_id) === Number(roomId)) {
      throw new HttpError(
        409,
        'SCHEDULE_CONFLICT',
        `تعارض قاعة: القاعة "${slot.room_name}" محجوزة لمجموعة "${slot.group_name}" من ${slot.start_time} إلى ${slot.end_time}`,
        { conflictType: 'room', conflictSlotId: slot.id }
      );
    }
    if (Number(slot.instructor_id) === Number(instructorId)) {
      throw new HttpError(
        409,
        'SCHEDULE_CONFLICT',
        `تعارض مدرس: ${slot.instructor_name} لديه حصة أخرى لمجموعة "${slot.group_name}" من ${slot.start_time} إلى ${slot.end_time}`,
        { conflictType: 'instructor', conflictSlotId: slot.id }
      );
    }
    if (Number(slot.branch_id) === Number(branchId) && String(slot.grade).trim() === String(grade).trim()) {
      throw new HttpError(
        409,
        'SCHEDULE_CONFLICT',
        `تعارض صف دراسي: يوجد موعد آخر لنفس الصف (${grade}) في نفس الفرع من ${slot.start_time} إلى ${slot.end_time}`,
        { conflictType: 'grade', conflictSlotId: slot.id }
      );
    }
  }
}
