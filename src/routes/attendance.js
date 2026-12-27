import { appendAuditLog } from '../security/audit.js';
import {
  hasPermission,
  HttpError,
  requireAuth,
  requireModule,
  requirePermission,
  resolveTenantBranchId,
} from '../security/rbac.js';
import { parsePositiveInt } from '../security/sanitize.js';
import {
  getAttendanceRoster,
  getSessionPaymentSummaryData,
  quickCollectAtDoor,
  scanStudentAttendance,
  sweepSessionAbsentees,
} from '../services/attendance.js';
import { readJsonBody, sendJson } from './http.js';

export async function handleAttendanceRoutes({ req, res, db, tenant, subpath }) {
  if (!subpath.startsWith('/attendance')) return false;

  const user = requireAuth(req, db, tenant);
  requireModule(tenant, 'attendance');

  if (req.method === 'GET' && subpath === '/attendance/roster') {
    requirePermission(user, 'attendance:read');
    const url = new URL(req.url, 'http://localhost');
    const branchIdParam = url.searchParams.get('branchId');
    const branchId = branchIdParam && branchIdParam !== 'all'
      ? resolveTenantBranchId(db, tenant.id, branchIdParam)
      : null;

    const students = getAttendanceRoster(db, tenant.id, branchId);
    return sendJson(res, 200, {
      tenantSlug: tenant.slug,
      generatedAt: new Date().toISOString(),
      students,
    });
  }

  if (req.method === 'GET' && subpath === '/attendance/sessions') {
    requirePermission(user, 'attendance:read');
    const url = new URL(req.url, 'http://localhost');
    const branchIdParam = url.searchParams.get('branchId');

    let sql = `
      SELECT ats.*, g.name AS group_name, g.grade, b.name AS branch_name,
        (SELECT COUNT(*) FROM attendance_records ar WHERE ar.session_id = ats.id AND ar.tenant_id = ats.tenant_id AND ar.status IN ('present', 'late', 'makeup')) AS present_count,
        (SELECT COUNT(*) FROM attendance_records ar WHERE ar.session_id = ats.id AND ar.tenant_id = ats.tenant_id AND ar.status = 'absent') AS absent_count
      FROM attendance_sessions ats
      LEFT JOIN groups g ON g.id = ats.group_id
      LEFT JOIN branches b ON b.id = ats.branch_id
      WHERE ats.tenant_id = ?
    `;
    const params = [tenant.id];
    const branchId = branchIdParam && branchIdParam !== 'all' ? resolveTenantBranchId(db, tenant.id, branchIdParam) : null;
    if (branchId) {
      sql += ' AND ats.branch_id = ?';
      params.push(branchId);
    }
    sql += ' ORDER BY ats.id DESC';

    const sessions = db.prepare(sql).all(...params);
    return sendJson(res, 200, { sessions });
  }

  if (req.method === 'POST' && subpath === '/attendance/sessions') {
    requirePermission(user, 'attendance:write');
    const body = await readJsonBody(req);
    const groupId = parsePositiveInt(body.groupId);
    const title = String(body.title || '').trim();
    const topic = String(body.topic || '').trim();
    const sessionDate = String(body.sessionDate || new Date().toISOString().slice(0, 10)).trim();

    if (!groupId || !title) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'المجموعة وعنوان الحصة مطلوبان');
    }
    const group = db.prepare('SELECT * FROM groups WHERE id = ? AND tenant_id = ?').get(groupId, tenant.id);
    if (!group) {
      throw new HttpError(404, 'GROUP_NOT_FOUND', 'المجموعة غير موجودة');
    }

    const info = db.prepare(`
      INSERT INTO attendance_sessions (tenant_id, branch_id, group_id, title, topic, session_date, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(tenant.id, group.branch_id, group.id, title, topic, sessionDate, user.id);

    const session = db.prepare(`
      SELECT ats.*, g.name AS group_name FROM attendance_sessions ats
      LEFT JOIN groups g ON g.id = ats.group_id
      WHERE ats.id = ? AND ats.tenant_id = ?
    `).get(info.lastInsertRowid, tenant.id);

    appendAuditLog(db, {
      tenantId: tenant.id,
      userId: user.id,
      username: user.username,
      action: 'SESSION_CREATED',
      entity: 'attendance_sessions',
      entityId: session.id,
      details: { groupId, title, sessionDate },
    });

    return sendJson(res, 201, { session });
  }

  const sessRecordsMatch = /^\/attendance\/sessions\/(\d+)\/records$/.exec(subpath);
  if (req.method === 'GET' && sessRecordsMatch) {
    requirePermission(user, 'attendance:read');
    const sessionId = Number(sessRecordsMatch[1]);
    const summaryData = getSessionPaymentSummaryData(db, tenant.id, sessionId);
    return sendJson(res, 200, summaryData);
  }

  const sessPaySummaryMatch = /^\/attendance\/sessions\/(\d+)\/payment-summary$/.exec(subpath);
  if (req.method === 'GET' && sessPaySummaryMatch) {
    requirePermission(user, 'attendance:read');
    const sessionId = Number(sessPaySummaryMatch[1]);
    const summaryData = getSessionPaymentSummaryData(db, tenant.id, sessionId);
    return sendJson(res, 200, summaryData);
  }

  if (req.method === 'GET' && subpath === '/attendance/absences') {
    requirePermission(user, 'attendance:read');
    const url = new URL(req.url, 'http://localhost');
    const identifier = String(url.searchParams.get('studentIdentifier') || '').trim();
    let sql = `
      SELECT ar.id, ar.session_id, ats.title AS session_title, ats.topic, ats.session_date, s.id AS student_id, s.student_code, s.full_name
      FROM attendance_records ar
      JOIN attendance_sessions ats ON ats.id = ar.session_id
      JOIN students s ON s.id = ar.student_id
      WHERE ar.tenant_id = ? AND ar.status = 'absent'
    `;
    const params = [tenant.id];
    if (identifier) {
      sql += ' AND (UPPER(s.permanent_barcode) = UPPER(?) OR UPPER(s.student_code) = UPPER(?) OR CAST(s.id AS TEXT) = ?)';
      params.push(identifier, identifier, identifier);
    }
    sql += ' ORDER BY ats.session_date DESC';
    const absences = db.prepare(sql).all(...params);
    return sendJson(res, 200, { absences });
  }

  if (req.method === 'POST' && subpath === '/attendance/scan') {
    requirePermission(user, 'attendance:write');
    const body = await readJsonBody(req);
    const sessionId = parsePositiveInt(body.sessionId);
    if (!sessionId) {
      throw new HttpError(400, 'INVALID_SESSION', 'يرجى اختيار الحصة أولاً');
    }
    const result = scanStudentAttendance(db, {
      tenantId: tenant.id,
      tenantSlug: tenant.slug,
      userId: user.id,
      username: user.username,
      sessionId,
      identifier: body.identifier,
      isMakeup: Boolean(body.isMakeup),
      makeupForSessionId: body.makeupForSessionId ? Number(body.makeupForSessionId) : null,
    });
    return sendJson(res, 200, result);
  }

  if (req.method === 'POST' && subpath === '/attendance/quick-collect') {
    if (!hasPermission(user.role, 'attendance:collect') && !hasPermission(user.role, 'billing:collect')) {
      throw new HttpError(403, 'FORBIDDEN_ROLE', 'صلاحيات حسابك لا تسمح بهذه العملية');
    }
    const body = await readJsonBody(req);
    const studentId = parsePositiveInt(body.studentId);
    if (!studentId) {
      throw new HttpError(400, 'INVALID_STUDENT', 'يرجى تحديد الطالب');
    }
    const sessionId = body.sessionId ? parsePositiveInt(body.sessionId) : null;
    const result = quickCollectAtDoor(db, {
      tenantId: tenant.id,
      userId: user.id,
      username: user.username,
      studentId,
      sessionId,
      amount: body.amount,
      method: String(body.method || 'cash').trim(),
      notes: String(body.notes || '').trim(),
    });
    return sendJson(res, 201, result);
  }

  const sweepMatch = /^\/attendance\/sessions\/(\d+)\/sweep$/.exec(subpath);
  if (req.method === 'POST' && sweepMatch) {
    requirePermission(user, 'attendance:write');
    const sessionId = Number(sweepMatch[1]);
    const result = sweepSessionAbsentees(db, {
      tenantId: tenant.id,
      sessionId,
      userId: user.id,
      username: user.username,
    });
    return sendJson(res, 200, result);
  }

  return false;
}
