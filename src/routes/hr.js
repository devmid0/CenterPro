import { ROLE_LABELS_AR } from '../config.js';
import { HttpError, requireAuth, requireModule, requirePermission, resolveTenantBranchId } from '../security/rbac.js';
import { parsePositiveInt } from '../security/sanitize.js';
import { getOpenShift } from '../services/billing.js';
import { calculateInstructorPayroll, closeShift, openShift } from '../services/hr.js';
import { readJsonBody, sendJson } from './http.js';

export async function handleHrRoutes({ req, res, db, tenant, subpath }) {
  if (!subpath.startsWith('/hr')) return false;

  const user = requireAuth(req, db, tenant);
  requireModule(tenant, 'hr_shifts');

  if (req.method === 'GET' && subpath === '/hr/overview') {
    requirePermission(user, 'hr:read');
    const url = new URL(req.url, 'http://localhost');
    const branchParam = url.searchParams.get('branchId');
    const branchId = branchParam && branchParam !== 'all' ? resolveTenantBranchId(db, tenant.id, branchParam) : null;

    const openShiftRow = getOpenShift(db, tenant.id, branchId);
    const shifts = db.prepare(`
      SELECT sh.*, u.full_name AS user_name, b.name AS branch_name
      FROM shifts sh
      JOIN users u ON u.id = sh.user_id
      LEFT JOIN branches b ON b.id = sh.branch_id
      WHERE sh.tenant_id = ? ${branchId ? 'AND sh.branch_id = ?' : ''}
      ORDER BY sh.id DESC
      LIMIT 20
    `).all(...(branchId ? [tenant.id, branchId] : [tenant.id]));

    const staff = db.prepare(`
      SELECT id, full_name, username, role, branch_id, payout_mode, payout_value
      FROM users WHERE tenant_id = ? AND is_active = 1
      ORDER BY id ASC
    `).all(tenant.id).map((u) => ({ ...u, roleAr: ROLE_LABELS_AR[u.role] || u.role }));

    const hrKpis = db.prepare(`
      SELECT u.id AS user_id, u.full_name, u.role,
        COALESCE(SUM(ha.hours_worked), 0) AS total_hours,
        COALESCE(SUM(ha.bonus), 0) AS total_bonus,
        COALESCE(SUM(ha.deduction), 0) AS total_deduction
      FROM users u
      LEFT JOIN hr_attendance ha ON ha.user_id = u.id AND ha.tenant_id = u.tenant_id
      WHERE u.tenant_id = ? AND u.is_active = 1
      GROUP BY u.id
      ORDER BY u.id ASC
    `).all(tenant.id).map((r) => ({ ...r, roleAr: ROLE_LABELS_AR[r.role] || r.role }));

    const payouts = db.prepare(`
      SELECT ip.*, u.full_name AS instructor_name
      FROM instructor_payouts ip
      JOIN users u ON u.id = ip.instructor_id
      WHERE ip.tenant_id = ?
      ORDER BY ip.id DESC
    `).all(tenant.id);

    return sendJson(res, 200, {
      openShift: openShiftRow || null,
      shifts,
      staff,
      hrKpis,
      payouts,
    });
  }

  if (req.method === 'POST' && subpath === '/hr/shifts/open') {
    requirePermission(user, 'hr:shift');
    const body = await readJsonBody(req);
    const branchId = resolveTenantBranchId(db, tenant.id, body.branchId, user.branch_id);
    const shift = openShift(db, {
      tenantId: tenant.id,
      branchId,
      userId: user.id,
      username: user.username,
      openingCash: body.openingCash ?? 0,
    });
    return sendJson(res, 201, { shift });
  }

  const closeMatch = /^\/hr\/shifts\/(\d+)\/close$/.exec(subpath);
  if (req.method === 'POST' && closeMatch) {
    requirePermission(user, 'hr:shift');
    const shiftId = Number(closeMatch[1]);
    const body = await readJsonBody(req);
    if (body.countedCash === undefined || body.countedCash === null || body.countedCash === '') {
      throw new HttpError(400, 'MISSING_COUNTED_CASH', 'يرجى إدخال الجرد الفعلي بالدرج');
    }
    const shift = closeShift(db, {
      tenantId: tenant.id,
      shiftId,
      countedCash: body.countedCash,
      closingNotes: body.closingNotes || '',
      userId: user.id,
      username: user.username,
    });
    return sendJson(res, 200, { shift });
  }

  if (req.method === 'POST' && subpath === '/hr/attendance') {
    if (!['owner', 'admin', 'accountant', 'supervisor'].includes(user.role)) {
      throw new HttpError(403, 'FORBIDDEN_ROLE', 'غير مصرح بتسجيل يومية الموظفين');
    }
    const body = await readJsonBody(req);
    const targetUserId = parsePositiveInt(body.userId);
    const workDate = String(body.workDate || new Date().toISOString().slice(0, 10)).trim();
    const hoursWorked = Math.max(0, Number(body.hoursWorked ?? 8));
    const bonus = Math.max(0, Number(body.bonus ?? 0));
    const deduction = Math.max(0, Number(body.deduction ?? 0));

    const target = db.prepare('SELECT id FROM users WHERE id = ? AND tenant_id = ?').get(targetUserId, tenant.id);
    if (!target) throw new HttpError(404, 'USER_NOT_FOUND', 'الموظف غير موجود');

    const info = db.prepare(`
      INSERT INTO hr_attendance (tenant_id, user_id, work_date, hours_worked, bonus, deduction, notes)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(tenant.id, targetUserId, workDate, hoursWorked, bonus, deduction, String(body.notes || '').trim());

    const entry = db.prepare('SELECT * FROM hr_attendance WHERE id = ?').get(info.lastInsertRowid);
    return sendJson(res, 201, { entry });
  }

  if (req.method === 'POST' && subpath === '/hr/payroll') {
    if (!['owner', 'admin', 'accountant'].includes(user.role)) {
      throw new HttpError(403, 'FORBIDDEN_ROLE', 'حساب مستحقات المدرسين مقتصر على المدير أو المحاسب');
    }
    const body = await readJsonBody(req);
    const instructorId = parsePositiveInt(body.instructorId);
    if (!instructorId) {
      throw new HttpError(400, 'INVALID_INSTRUCTOR', 'يرجى اختيار المدرس');
    }
    const payout = calculateInstructorPayroll(db, {
      tenantId: tenant.id,
      instructorId,
      period: body.period,
      roomRentDeduction: body.roomRentDeduction ?? 0,
      userId: user.id,
      username: user.username,
    });
    return sendJson(res, 201, { payout });
  }

  return false;
}
