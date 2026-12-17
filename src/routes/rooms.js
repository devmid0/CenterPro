import { appendAuditLog } from '../security/audit.js';
import { HttpError, requireAuth, requireModule, requirePermission, resolveTenantBranchId } from '../security/rbac.js';
import { parsePositiveInt } from '../security/sanitize.js';
import { assertSlotNoConflict } from '../services/scheduling.js';
import { readJsonBody, sendJson } from './http.js';

export async function handleRoomsRoutes({ req, res, db, tenant, subpath }) {
  if (!subpath.startsWith('/rooms')) return false;

  const user = requireAuth(req, db, tenant);
  requireModule(tenant, 'rooms');

  if (req.method === 'GET' && subpath === '/rooms/overview') {
    requirePermission(user, 'rooms:read');
    const url = new URL(req.url, 'http://localhost');
    const branchParam = url.searchParams.get('branchId');
    const branchId = branchParam && branchParam !== 'all' ? resolveTenantBranchId(db, tenant.id, branchParam) : null;
    const brClause = branchId ? 'AND branch_id = ?' : '';
    const params = branchId ? [tenant.id, branchId] : [tenant.id];

    const rooms = db.prepare(`
      SELECT r.*, b.name AS branch_name
      FROM rooms r
      LEFT JOIN branches b ON b.id = r.branch_id
      WHERE r.tenant_id = ? ${branchId ? 'AND r.branch_id = ?' : ''}
      ORDER BY r.id ASC
    `).all(...params);

    const groups = db.prepare(`
      SELECT g.*, r.name AS room_name, r.capacity AS room_capacity, u.full_name AS instructor_name, b.name AS branch_name,
        (SELECT COUNT(*) FROM students s WHERE s.tenant_id = g.tenant_id AND s.group_id = g.id AND s.status != 'dropped') AS enrolled_count
      FROM groups g
      LEFT JOIN rooms r ON r.id = g.room_id
      LEFT JOIN users u ON u.id = g.instructor_id
      LEFT JOIN branches b ON b.id = g.branch_id
      WHERE g.tenant_id = ? ${branchId ? 'AND g.branch_id = ?' : ''}
      ORDER BY g.id ASC
    `).all(...params);

    const slots = db.prepare(`
      SELECT s.*, g.name AS group_name, r.name AS room_name, u.full_name AS instructor_name, b.name AS branch_name
      FROM schedule_slots s
      LEFT JOIN groups g ON g.id = s.group_id
      LEFT JOIN rooms r ON r.id = s.room_id
      LEFT JOIN users u ON u.id = s.instructor_id
      LEFT JOIN branches b ON b.id = s.branch_id
      WHERE s.tenant_id = ? ${branchId ? 'AND s.branch_id = ?' : ''}
      ORDER BY s.day_of_week ASC, s.start_time ASC
    `).all(...params);

    const instructors = db.prepare(`
      SELECT id, full_name, role, branch_id FROM users
      WHERE tenant_id = ? AND role IN ('owner', 'admin', 'instructor') AND is_active = 1
      ORDER BY id ASC
    `).all(tenant.id);

    return sendJson(res, 200, { rooms, groups, slots, instructors });
  }

  if (req.method === 'POST' && subpath === '/rooms') {
    requirePermission(user, 'rooms:write');
    const body = await readJsonBody(req);
    const name = String(body.name || '').trim();
    const capacity = parsePositiveInt(body.capacity);
    const branchId = resolveTenantBranchId(db, tenant.id, body.branchId, user.branch_id);

    if (!name || !capacity || !branchId) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'اسم القاعة والسعة مطلوبان');
    }

    const info = db.prepare(`
      INSERT INTO rooms (tenant_id, branch_id, name, capacity, floor, equipment)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(tenant.id, branchId, name, capacity, String(body.floor || '').trim(), String(body.equipment || '').trim());

    const room = db.prepare('SELECT * FROM rooms WHERE id = ?').get(info.lastInsertRowid);
    appendAuditLog(db, {
      tenantId: tenant.id,
      userId: user.id,
      username: user.username,
      action: 'ROOM_CREATED',
      entity: 'rooms',
      entityId: room.id,
      details: { name, capacity },
    });
    return sendJson(res, 201, { room });
  }

  if (req.method === 'POST' && subpath === '/rooms/groups') {
    requirePermission(user, 'rooms:write');
    const body = await readJsonBody(req);
    const name = String(body.name || '').trim();
    const grade = String(body.grade || '').trim();
    const maxCapacity = parsePositiveInt(body.maxCapacity || 50);
    const monthlyFee = Math.max(0, Number(body.monthlyFee || 0));
    const roomId = body.roomId ? Number(body.roomId) : null;
    const instructorId = body.instructorId ? Number(body.instructorId) : user.id;

    if (!name || !grade || !maxCapacity) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'اسم المجموعة والصف والحد الأقصى مطلوبون');
    }

    const hasRequestedBranch = body.branchId !== undefined && body.branchId !== null && String(body.branchId).trim() !== '';
    let branchId = resolveTenantBranchId(db, tenant.id, body.branchId, user.branch_id);
    if (roomId) {
      const room = db.prepare('SELECT * FROM rooms WHERE id = ? AND tenant_id = ?').get(roomId, tenant.id);
      if (!room) throw new HttpError(404, 'ROOM_NOT_FOUND', 'القاعة غير موجودة');
      if (!hasRequestedBranch) {
        branchId = room.branch_id;
      }
    }

    const instructor = db.prepare('SELECT id FROM users WHERE id = ? AND tenant_id = ?').get(instructorId, tenant.id);
    if (!instructor) throw new HttpError(404, 'INSTRUCTOR_NOT_FOUND', 'المدرس غير موجود');

    const info = db.prepare(`
      INSERT INTO groups (tenant_id, branch_id, room_id, instructor_id, name, grade, max_capacity, monthly_fee)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(tenant.id, branchId, roomId, instructorId, name, grade, maxCapacity, monthlyFee);

    const group = db.prepare('SELECT * FROM groups WHERE id = ?').get(info.lastInsertRowid);
    appendAuditLog(db, {
      tenantId: tenant.id,
      userId: user.id,
      username: user.username,
      action: 'GROUP_CREATED',
      entity: 'groups',
      entityId: group.id,
      details: { name, grade, maxCapacity, roomId },
    });
    return sendJson(res, 201, { group });
  }

  if (req.method === 'POST' && subpath === '/rooms/slots') {
    requirePermission(user, 'rooms:write');
    const body = await readJsonBody(req);
    const groupId = parsePositiveInt(body.groupId);
    const roomId = parsePositiveInt(body.roomId);
    const instructorId = parsePositiveInt(body.instructorId);
    const dayOfWeek = String(body.dayOfWeek || '').trim();
    const startTime = String(body.startTime || '').trim();
    const endTime = String(body.endTime || '').trim();

    if (!groupId || !roomId || !instructorId || !dayOfWeek || !startTime || !endTime) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'جميع بيانات الموعد مطلوبة');
    }

    const group = db.prepare('SELECT * FROM groups WHERE id = ? AND tenant_id = ?').get(groupId, tenant.id);
    if (!group) throw new HttpError(404, 'GROUP_NOT_FOUND', 'المجموعة غير موجودة');
    const room = db.prepare('SELECT * FROM rooms WHERE id = ? AND tenant_id = ?').get(roomId, tenant.id);
    if (!room) throw new HttpError(404, 'ROOM_NOT_FOUND', 'القاعة غير موجودة');
    const instructor = db.prepare('SELECT * FROM users WHERE id = ? AND tenant_id = ?').get(instructorId, tenant.id);
    if (!instructor) throw new HttpError(404, 'INSTRUCTOR_NOT_FOUND', 'المدرس غير موجود');

    const branchId = room.branch_id;
    const grade = String(body.grade || group.grade).trim();

    assertSlotNoConflict(db, tenant.id, {
      branchId,
      roomId,
      instructorId,
      grade,
      dayOfWeek,
      startTime,
      endTime,
    });

    const info = db.prepare(`
      INSERT INTO schedule_slots (tenant_id, branch_id, group_id, room_id, instructor_id, grade, day_of_week, start_time, end_time)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(tenant.id, branchId, groupId, roomId, instructorId, grade, dayOfWeek, startTime, endTime);

    const slot = db.prepare(`
      SELECT s.*, g.name AS group_name, r.name AS room_name, u.full_name AS instructor_name
      FROM schedule_slots s
      LEFT JOIN groups g ON g.id = s.group_id
      LEFT JOIN rooms r ON r.id = s.room_id
      LEFT JOIN users u ON u.id = s.instructor_id
      WHERE s.id = ?
    `).get(info.lastInsertRowid);

    appendAuditLog(db, {
      tenantId: tenant.id,
      userId: user.id,
      username: user.username,
      action: 'SCHEDULE_SLOT_CREATED',
      entity: 'schedule_slots',
      entityId: slot.id,
      details: { groupId, roomId, instructorId, dayOfWeek, startTime, endTime },
    });

    return sendJson(res, 201, { slot });
  }

  return false;
}
