import { RBAC_MATRIX } from '../config.js';
import { parseCookies, verifyToken } from './crypto.js';
import { parsePositiveInt } from './sanitize.js';
import { getEffectiveModules } from '../services/modules.js';

export class HttpError extends Error {
  constructor(status, code, message, extra = null) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

export function resolveTenantBySlug(db, slug) {
  const tenant = db.prepare('SELECT * FROM tenants WHERE slug = ?').get(slug);
  if (!tenant) {
    throw new HttpError(404, 'TENANT_NOT_FOUND', 'المساحة التعليمية غير موجودة');
  }
  return tenant;
}

export function assertTenantActive(tenant) {
  if (tenant && tenant.subscription_status === 'suspended') {
    throw new HttpError(
      403,
      'TENANT_SUSPENDED',
      'تم إيقاف اشتراك المساحة مؤقتاً — يرجى التواصل مع إدارة سنتر برو للتجديد'
    );
  }
}

export function requireSuperAdmin(req, db) {
  const cookies = parseCookies(req.headers.cookie || '');
  const rawToken = cookies.cp_superadmin_session || (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  const payload = verifyToken(rawToken);
  if (!payload || payload.kind !== 'superadmin' || !payload.adminId) {
    throw new HttpError(401, 'UNAUTHORIZED', 'يرجى تسجيل الدخول بحساب مالك المنصة أولاً');
  }
  const admin = db.prepare('SELECT id, username, full_name, token_version, created_at FROM platform_admins WHERE id = ?').get(payload.adminId);
  if (!admin || Number(payload.tv || 1) !== Number(admin.token_version || 1)) {
    throw new HttpError(401, 'UNAUTHORIZED', 'انتهت صلاحية الجلسة — يرجى تسجيل الدخول مجدداً');
  }
  return admin;
}

export function hasPermission(role, permission) {
  const perms = RBAC_MATRIX[role] || [];
  if (perms.includes('*')) return true;
  if (perms.includes(permission)) return true;
  const [domain] = String(permission).split(':');
  return perms.includes(`${domain}:*`);
}

export function requireAuth(req, db, tenant) {
  const cookies = parseCookies(req.headers.cookie || '');
  const rawToken = cookies.cp_staff_session || (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  const payload = verifyToken(rawToken);
  if (!payload || payload.kind !== 'staff' || Number(payload.tenantId) !== Number(tenant.id)) {
    throw new HttpError(401, 'UNAUTHORIZED', 'يرجى تسجيل الدخول أولاً');
  }
  const user = db.prepare('SELECT id, tenant_id, branch_id, full_name, username, role, payout_mode, payout_value, is_active, token_version FROM users WHERE id = ? AND tenant_id = ?').get(payload.userId, tenant.id);
  if (!user || !user.is_active || Number(payload.tv || 1) !== Number(user.token_version || 1)) {
    throw new HttpError(401, 'UNAUTHORIZED', 'انتهت صلاحية الجلسة أو الحساب غير نشط');
  }
  return user;
}

export function requireRole(user, ...allowedRoles) {
  if (!user || !allowedRoles.includes(user.role)) {
    throw new HttpError(403, 'FORBIDDEN_ROLE', 'صلاحيات حسابك لا تسمح بهذه العملية');
  }
}

export function requirePermission(user, permission) {
  if (!user || !hasPermission(user.role, permission)) {
    throw new HttpError(403, 'FORBIDDEN_ROLE', 'صلاحيات حسابك لا تسمح بهذه العملية');
  }
}

export function requireModule(tenant, moduleKey) {
  const effective = getEffectiveModules(tenant);
  if (!effective[moduleKey]) {
    throw new HttpError(403, 'MODULE_LOCKED', 'هذه الميزة غير مفعّلة في باقتك الحالية', { moduleKey });
  }
}

export function requirePortalAuth(req, db, tenant) {
  const cookies = parseCookies(req.headers.cookie || '');
  const rawToken = cookies.cp_portal_session || (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  const payload = verifyToken(rawToken);
  if (!payload || payload.kind !== 'portal' || Number(payload.tenantId) !== Number(tenant.id)) {
    throw new HttpError(401, 'PORTAL_UNAUTHORIZED', 'يرجى تسجيل الدخول لبوابة الطالب أولاً');
  }
  const student = db.prepare(`
    SELECT id, tenant_id, branch_id, group_id, student_code, full_name, grade, track, school,
           phone, father_phone, mother_phone, address, notes, status, token_version, created_at
    FROM students WHERE id = ? AND tenant_id = ?
  `).get(payload.studentId, tenant.id);
  if (!student || Number(payload.tv || 1) !== Number(student.token_version || 1)) {
    throw new HttpError(401, 'PORTAL_UNAUTHORIZED', 'انتهت صلاحية جلسة بوابة الطالب — يرجى تسجيل الدخول مجدداً');
  }
  return student;
}

/**
 * Resolves and verifies that a branch belongs to the specified tenant.
 * Throws 404 BRANCH_NOT_FOUND if an explicit branchId is invalid or belongs to another tenant.
 */
export function resolveTenantBranchId(db, tenantId, requestedBranchId, fallbackBranchId = null) {
  const hasRequested =
    requestedBranchId !== undefined &&
    requestedBranchId !== null &&
    String(requestedBranchId).trim() !== '';

  if (hasRequested) {
    const parsedId = parsePositiveInt(requestedBranchId);
    if (!parsedId) {
      throw new HttpError(404, 'BRANCH_NOT_FOUND', 'الفرع غير موجود');
    }
    const branch = db.prepare('SELECT id FROM branches WHERE id = ? AND tenant_id = ?').get(parsedId, tenantId);
    if (!branch) {
      throw new HttpError(404, 'BRANCH_NOT_FOUND', 'الفرع غير موجود');
    }
    return branch.id;
  }

  if (fallbackBranchId) {
    const parsedFallback = parsePositiveInt(fallbackBranchId);
    if (parsedFallback) {
      const branch = db.prepare('SELECT id FROM branches WHERE id = ? AND tenant_id = ?').get(parsedFallback, tenantId);
      if (branch) return branch.id;
    }
  }

  const firstBranch = db.prepare('SELECT id FROM branches WHERE tenant_id = ? ORDER BY id ASC LIMIT 1').get(tenantId);
  if (!firstBranch) {
    throw new HttpError(404, 'BRANCH_NOT_FOUND', 'الفرع غير موجود');
  }
  return firstBranch.id;
}
