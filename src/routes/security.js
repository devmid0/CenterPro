import { ROLE_LABELS_AR } from '../config.js';
import { appendAuditLog } from '../security/audit.js';
import { hashPassword } from '../security/crypto.js';
import { HttpError, requireAuth, requireModule, requirePermission, requireRole, resolveTenantBranchId } from '../security/rbac.js';
import { parsePositiveInt, toCsvWithBom } from '../security/sanitize.js';
import { scanStudentAttendance } from '../services/attendance.js';
import {
  createDatabaseBackup,
  exportTenantBackupJson,
  listBackups,
  restoreTenantBackupJson,
} from '../services/backup.js';
import { collectPayment } from '../services/billing.js';
import { issueBooklet } from '../services/inventory.js';
import { getEffectiveModules } from '../services/modules.js';
import { processSyncBatch } from '../services/sync.js';
import { readJsonBody, sendJson } from './http.js';

const ALLOWED_STAFF_ROLES = ['owner', 'admin', 'supervisor', 'instructor', 'accountant', 'receptionist', 'secretary', 'assistant'];

export async function handleSecurityAndSyncRoutes({ req, res, db, tenant, subpath, backupDir }) {
  if (req.method === 'POST' && subpath === '/sync/batch') {
    const user = requireAuth(req, db, tenant);
    requirePermission(user, 'sync:write');
    const body = await readJsonBody(req);
    const operations = Array.isArray(body.operations) ? body.operations : [];
    const effectiveModules = getEffectiveModules(tenant);

    const results = processSyncBatch(db, {
      tenantId: tenant.id,
      user,
      operations,
      executeOperation(op) {
        try {
          const opPath = String(op.path || '');
          const opBody = op.body || {};

          if (opPath.endsWith('/attendance/scan')) {
            if (!effectiveModules.attendance) throw new HttpError(403, 'MODULE_LOCKED', 'موديول الحضور مقفول');
            requirePermission(user, 'attendance:write');
            const data = scanStudentAttendance(db, {
              tenantId: tenant.id,
              tenantSlug: tenant.slug,
              userId: user.id,
              username: user.username,
              sessionId: Number(opBody.sessionId),
              identifier: opBody.identifier,
              isMakeup: Boolean(opBody.isMakeup),
              makeupForSessionId: opBody.makeupForSessionId ? Number(opBody.makeupForSessionId) : null,
            });
            return { statusCode: 200, data };
          }

          if (opPath.endsWith('/billing/payments')) {
            if (!effectiveModules.billing) throw new HttpError(403, 'MODULE_LOCKED', 'موديول الحسابات مقفول');
            if (!['owner', 'admin', 'accountant', 'receptionist', 'secretary'].includes(user.role)) {
              requirePermission(user, 'billing:collect');
            }
            const payment = collectPayment(db, {
              tenantId: tenant.id,
              branchId: opBody.branchId,
              studentId: Number(opBody.studentId),
              invoiceId: opBody.invoiceId ? Number(opBody.invoiceId) : null,
              amount: opBody.amount,
              method: opBody.method || 'cash',
              notes: opBody.notes || '',
              userId: user.id,
              username: user.username,
            });
            return { statusCode: 201, data: { payment } };
          }

          if (opPath.endsWith('/inventory/issue')) {
            if (!effectiveModules.inventory) throw new HttpError(403, 'MODULE_LOCKED', 'موديول المخزون مقفول');
            if (!['owner', 'admin', 'supervisor', 'accountant', 'receptionist', 'secretary'].includes(user.role)) {
              requirePermission(user, 'inventory:issue');
            }
            const issuance = issueBooklet(db, {
              tenantId: tenant.id,
              bookletId: Number(opBody.bookletId),
              studentIdentifier: opBody.studentIdentifier,
              payNow: opBody.payNow !== false,
              userId: user.id,
              username: user.username,
            });
            return { statusCode: 201, data: { issuance } };
          }

          throw new HttpError(400, 'UNSUPPORTED_SYNC_OP', `العملية غير مدعومة للمزامنة: ${opPath}`);
        } catch (err) {
          if (err instanceof HttpError) {
            return { statusCode: err.status, data: { error: { code: err.code, message: err.message } } };
          }
          return { statusCode: 500, data: { error: { code: 'SYNC_OP_ERROR', message: err.message } } };
        }
      },
    });

    return sendJson(res, 200, { results });
  }

  if (!subpath.startsWith('/security')) return false;

  const user = requireAuth(req, db, tenant);
  requireModule(tenant, 'security_offline');

  if (req.method === 'GET' && subpath === '/security/overview') {
    if (!['owner', 'admin', 'supervisor', 'accountant'].includes(user.role)) {
      requirePermission(user, 'security:read');
    }
    const users = db.prepare(`
      SELECT u.id, u.full_name, u.username, u.role, u.branch_id, u.payout_mode, u.payout_value, u.is_active, b.name AS branch_name
      FROM users u
      LEFT JOIN branches b ON b.id = u.branch_id
      WHERE u.tenant_id = ?
      ORDER BY u.id ASC
    `).all(tenant.id).map((u) => ({ ...u, roleAr: ROLE_LABELS_AR[u.role] || u.role }));

    const auditLogs = db.prepare(`
      SELECT * FROM audit_logs WHERE tenant_id = ? ORDER BY id DESC LIMIT 50
    `).all(tenant.id);

    const backups = listBackups(backupDir);
    return sendJson(res, 200, { users, auditLogs, backups });
  }

  if (req.method === 'POST' && subpath === '/security/users') {
    requireRole(user, 'owner', 'admin');
    const body = await readJsonBody(req);
    const fullName = String(body.fullName || '').trim();
    const username = String(body.username || '').trim().toLowerCase();
    const role = String(body.role || 'secretary').trim();
    const password = String(body.password || '');
    const branchId = resolveTenantBranchId(db, tenant.id, body.branchId, user.branch_id);
    const payoutMode = ['fixed', 'percentage', 'per_student'].includes(body.payoutMode) ? body.payoutMode : 'fixed';
    const payoutValue = Math.max(0, Number(body.payoutValue || 0));

    if (!fullName || !username || password.length < 4) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'الاسم واسم المستخدم وكلمة المرور (4 أحرف+) مطلوبة');
    }

    if (!ALLOWED_STAFF_ROLES.includes(role)) {
      throw new HttpError(400, 'INVALID_ROLE', 'الدور الوظيفي غير صالح');
    }

    const passHash = hashPassword(password);
    const info = db.prepare(`
      INSERT INTO users (tenant_id, branch_id, full_name, username, password_hash, role, payout_mode, payout_value)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(tenant.id, branchId, fullName, username, passHash, role, payoutMode, payoutValue);

    const created = db.prepare(`
      SELECT id, full_name, username, role, branch_id, payout_mode, payout_value, is_active
      FROM users WHERE id = ?
    `).get(info.lastInsertRowid);

    appendAuditLog(db, {
      tenantId: tenant.id,
      userId: user.id,
      username: user.username,
      action: 'STAFF_USER_CREATED',
      entity: 'users',
      entityId: created.id,
      details: { username, role },
    });

    return sendJson(res, 201, { user: { ...created, roleAr: ROLE_LABELS_AR[created.role] || created.role } });
  }

  const userPatchMatch = /^\/security\/users\/(\d+)$/.exec(subpath);
  if (req.method === 'PATCH' && userPatchMatch) {
    requireRole(user, 'owner', 'admin');
    const targetId = parsePositiveInt(userPatchMatch[1]);
    const target = db.prepare('SELECT * FROM users WHERE id = ? AND tenant_id = ?').get(targetId, tenant.id);
    if (!target) {
      throw new HttpError(404, 'USER_NOT_FOUND', 'المستخدم غير موجود');
    }

    const body = await readJsonBody(req);
    const nextFullName = body.fullName !== undefined ? String(body.fullName).trim() : target.full_name;
    if (!nextFullName) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'الاسم مطلوب');
    }
    const nextRole = body.role !== undefined ? String(body.role).trim() : target.role;
    if (!ALLOWED_STAFF_ROLES.includes(nextRole)) {
      throw new HttpError(400, 'INVALID_ROLE', 'الدور الوظيفي غير صالح');
    }
    const nextBranchId = body.branchId !== undefined
      ? resolveTenantBranchId(db, tenant.id, body.branchId, target.branch_id)
      : target.branch_id;
    const nextIsActive = body.isActive !== undefined ? (body.isActive ? 1 : 0) : Number(target.is_active);
    const nextPayoutMode = body.payoutMode !== undefined && ['fixed', 'percentage', 'per_student'].includes(body.payoutMode)
      ? body.payoutMode
      : target.payout_mode;
    const nextPayoutValue = body.payoutValue !== undefined ? Math.max(0, Number(body.payoutValue || 0)) : Number(target.payout_value);

    if (Number(target.id) === Number(user.id) && nextIsActive === 0) {
      throw new HttpError(400, 'CANNOT_DEACTIVATE_SELF', 'لا يمكنك تعطيل حسابك الحالي');
    }

    let nextPasswordHash = target.password_hash;
    let shouldBumpTv = nextIsActive !== Number(target.is_active) || nextRole !== target.role;
    if (body.password !== undefined && String(body.password) !== '') {
      if (String(body.password).length < 4) {
        throw new HttpError(400, 'VALIDATION_ERROR', 'كلمة المرور يجب أن تكون 4 أحرف على الأقل');
      }
      nextPasswordHash = hashPassword(String(body.password));
      shouldBumpTv = true;
    }

    const nextTv = shouldBumpTv ? Number(target.token_version || 1) + 1 : Number(target.token_version || 1);

    db.prepare(`
      UPDATE users
      SET full_name = ?, role = ?, branch_id = ?, is_active = ?, payout_mode = ?, payout_value = ?, password_hash = ?, token_version = ?
      WHERE id = ? AND tenant_id = ?
    `).run(nextFullName, nextRole, nextBranchId, nextIsActive, nextPayoutMode, nextPayoutValue, nextPasswordHash, nextTv, target.id, tenant.id);

    appendAuditLog(db, {
      tenantId: tenant.id,
      userId: user.id,
      username: user.username,
      action: 'STAFF_USER_UPDATED',
      entity: 'users',
      entityId: target.id,
      details: { role: nextRole, isActive: Boolean(nextIsActive), sessionsRevoked: shouldBumpTv },
    });

    const updated = db.prepare(`
      SELECT id, full_name, username, role, branch_id, payout_mode, payout_value, is_active
      FROM users WHERE id = ?
    `).get(target.id);

    return sendJson(res, 200, { user: { ...updated, roleAr: ROLE_LABELS_AR[updated.role] || updated.role } });
  }

  const revokeSessionsMatch = /^\/security\/users\/(\d+)\/revoke-sessions$/.exec(subpath);
  if (req.method === 'POST' && revokeSessionsMatch) {
    requireRole(user, 'owner', 'admin');
    const targetId = parsePositiveInt(revokeSessionsMatch[1]);
    const target = db.prepare('SELECT id, username, token_version FROM users WHERE id = ? AND tenant_id = ?').get(targetId, tenant.id);
    if (!target) {
      throw new HttpError(404, 'USER_NOT_FOUND', 'المستخدم غير موجود');
    }

    db.prepare('UPDATE users SET token_version = token_version + 1 WHERE id = ? AND tenant_id = ?')
      .run(target.id, tenant.id);

    appendAuditLog(db, {
      tenantId: tenant.id,
      userId: user.id,
      username: user.username,
      action: 'USER_SESSIONS_REVOKED',
      entity: 'users',
      entityId: target.id,
      details: { targetUsername: target.username },
    });

    return sendJson(res, 200, { ok: true, userId: target.id });
  }

  if (req.method === 'GET' && subpath === '/security/export') {
    if (!['owner', 'admin', 'accountant', 'supervisor'].includes(user.role)) {
      requirePermission(user, 'security:export');
    }
    const url = new URL(req.url, 'http://localhost');
    const entity = String(url.searchParams.get('entity') || 'students').trim();

    let csvContent = '';
    if (entity === 'students') {
      const rows = db.prepare(`
        SELECT s.student_code, s.permanent_barcode, s.full_name, s.grade, s.track, s.phone, s.father_phone, s.status, g.name AS group_name
        FROM students s LEFT JOIN groups g ON g.id = s.group_id
        WHERE s.tenant_id = ? ORDER BY s.id ASC
      `).all(tenant.id);
      csvContent = toCsvWithBom(
        ['كود الطالب', 'الباركود الدائم', 'الاسم', 'الصف', 'الشعبة', 'المجموعة', 'موبايل الطالب', 'موبايل ولي الأمر', 'الحالة'],
        rows.map((r) => [r.student_code, r.permanent_barcode, r.full_name, r.grade, r.track, r.group_name || '', r.phone, r.father_phone, r.status])
      );
    } else if (entity === 'payments') {
      const rows = db.prepare(`
        SELECT p.receipt_number, s.student_code, s.full_name, p.amount, p.method, p.paid_at, p.notes
        FROM payments p JOIN students s ON s.id = p.student_id
        WHERE p.tenant_id = ? ORDER BY p.id DESC
      `).all(tenant.id);
      csvContent = toCsvWithBom(
        ['رقم الإيصال', 'كود الطالب', 'اسم الطالب', 'المبلغ', 'طريقة الدفع', 'التاريخ', 'ملاحظات'],
        rows.map((r) => [r.receipt_number, r.student_code, r.full_name, r.amount, r.method, r.paid_at, r.notes])
      );
    } else if (entity === 'attendance') {
      const rows = db.prepare(`
        SELECT ats.title, ats.session_date, s.student_code, s.full_name, ar.status, ar.scanned_at
        FROM attendance_records ar
        JOIN attendance_sessions ats ON ats.id = ar.session_id
        JOIN students s ON s.id = ar.student_id
        WHERE ar.tenant_id = ? ORDER BY ar.id DESC
      `).all(tenant.id);
      csvContent = toCsvWithBom(
        ['الحصة', 'التاريخ', 'كود الطالب', 'اسم الطالب', 'الحالة', 'وقت التسجيل'],
        rows.map((r) => [r.title, r.session_date, r.student_code, r.full_name, r.status, r.scanned_at])
      );
    } else if (entity === 'exams') {
      const rows = db.prepare(`
        SELECT e.title, s.student_code, s.full_name, er.form_code, er.score, er.max_score, er.percentage
        FROM exam_results er
        JOIN exams e ON e.id = er.exam_id
        JOIN students s ON s.id = er.student_id
        WHERE er.tenant_id = ? ORDER BY er.id DESC
      `).all(tenant.id);
      csvContent = toCsvWithBom(
        ['الامتحان', 'كود الطالب', 'اسم الطالب', 'النموذج', 'الدرجة', 'النهائية', 'النسبة %'],
        rows.map((r) => [r.title, r.student_code, r.full_name, r.form_code, r.score, r.max_score, r.percentage])
      );
    } else {
      throw new HttpError(400, 'INVALID_EXPORT_ENTITY', 'نوع التصدير غير مدعوم');
    }

    appendAuditLog(db, {
      tenantId: tenant.id,
      userId: user.id,
      username: user.username,
      action: 'CSV_EXPORTED',
      entity,
      entityId: '',
      details: { entity },
    });

    res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="centerpro-${tenant.slug}-${entity}.csv"`,
      'Cache-Control': 'no-store',
    });
    res.end(csvContent);
    return true;
  }

  if (req.method === 'POST' && subpath === '/security/backup') {
    requireRole(user, 'owner', 'admin');
    const backup = createDatabaseBackup(db, backupDir, 'manual');
    appendAuditLog(db, {
      tenantId: tenant.id,
      userId: user.id,
      username: user.username,
      action: 'BACKUP_CREATED',
      entity: 'backups',
      entityId: backup.filename,
      details: backup,
    });
    return sendJson(res, 201, { backup });
  }

  if (req.method === 'GET' && subpath === '/security/backup/download') {
    requireRole(user, 'owner', 'admin');
    const dump = exportTenantBackupJson(db, tenant.id);
    appendAuditLog(db, {
      tenantId: tenant.id,
      userId: user.id,
      username: user.username,
      action: 'BACKUP_DOWNLOADED',
      entity: 'backups',
      entityId: tenant.slug,
      details: { students: dump.tables.students.length },
    });

    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': `attachment; filename="centerpro-${tenant.slug}-backup.json"`,
      'Cache-Control': 'no-store',
    });
    res.end(JSON.stringify(dump, null, 2));
    return true;
  }

  if (req.method === 'POST' && subpath === '/security/restore') {
    requireRole(user, 'owner', 'admin');
    const body = await readJsonBody(req, 10 * 1024 * 1024);
    const restoredCounts = restoreTenantBackupJson(db, tenant.id, body, {
      actorUserId: user.id,
      actorUsername: user.username,
    });
    return sendJson(res, 200, { ok: true, restoredCounts });
  }

  return false;
}
