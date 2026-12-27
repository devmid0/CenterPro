import { ALL_MODULES, PLANS, ROLE_LABELS_AR } from '../config.js';
import { appendAuditLog } from '../security/audit.js';
import { buildCookieHeader, clearCookieHeader, parseCookies, signToken, verifyPassword, verifyToken } from '../security/crypto.js';
import { checkAndConsumeAuthLimit, extractClientIp, resetAuthLimit } from '../security/rate-limit.js';
import { HttpError, requireAuth, requireRole, resolveTenantBranchId } from '../security/rbac.js';
import { getEffectiveModules } from '../services/modules.js';
import { getOpenShift } from '../services/billing.js';
import { readJsonBody, sendJson } from './http.js';

export async function handleAuthAndTenantRoutes({ req, res, db, tenant, subpath, internalRpc }) {
  if (req.method === 'GET' && subpath === '/bootstrap') {
    const planMeta = PLANS[tenant.plan] || PLANS.pro;
    const effectiveModules = getEffectiveModules(tenant);

    let demoHint = null;
    if (tenant.is_demo) {
      const owner = db.prepare(`SELECT username FROM users WHERE tenant_id = ? AND role IN ('owner', 'admin') ORDER BY id ASC LIMIT 1`).get(tenant.id);
      const staff = db.prepare(`SELECT username, role FROM users WHERE tenant_id = ? ORDER BY id ASC`).all(tenant.id);
      demoHint = {
        username: owner?.username || 'admin',
        password: '123456',
        staffAccounts: staff.map((s) => ({ username: s.username, role: s.role, roleAr: ROLE_LABELS_AR[s.role] || s.role })),
      };
    }

    const cookies = parseCookies(req.headers.cookie || '');
    const rawToken = cookies.cp_staff_session || (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    const payload = verifyToken(rawToken);
    let authUser = null;
    if (payload && payload.kind === 'staff' && Number(payload.tenantId) === Number(tenant.id)) {
      const candidate = db.prepare(`
        SELECT id, tenant_id, branch_id, full_name, username, role, payout_mode, payout_value, token_version
        FROM users WHERE id = ? AND tenant_id = ? AND is_active = 1
      `).get(payload.userId, tenant.id);
      if (candidate && Number(payload.tv || 1) === Number(candidate.token_version || 1)) {
        authUser = candidate;
      }
    }

    const baseInfo = {
      tenant: {
        id: tenant.id,
        slug: tenant.slug,
        brandName: tenant.brand_name,
        subject: tenant.subject,
        whatsapp: tenant.whatsapp,
        primaryColor: tenant.primary_color,
        accentColor: tenant.accent_color,
        plan: tenant.plan,
        planMeta,
        moduleOverrides: JSON.parse(tenant.module_overrides || '{}'),
        effectiveModules,
        isDemo: Boolean(tenant.is_demo),
      },
      allModules: ALL_MODULES,
      plans: PLANS,
      demoHint,
    };

    if (!authUser) {
      return sendJson(res, 200, { ...baseInfo, authenticated: false, user: null });
    }

    const branches = db.prepare('SELECT * FROM branches WHERE tenant_id = ? ORDER BY id ASC').all(tenant.id);
    const groups = db.prepare(`
      SELECT g.*, r.name AS room_name, r.capacity AS room_capacity, u.full_name AS instructor_name
      FROM groups g
      LEFT JOIN rooms r ON r.id = g.room_id
      LEFT JOIN users u ON u.id = g.instructor_id
      WHERE g.tenant_id = ?
      ORDER BY g.id ASC
    `).all(tenant.id);
    const openShift = getOpenShift(db, tenant.id, authUser.branch_id);

    const { token_version: _tv, ...safeUser } = authUser;
    return sendJson(res, 200, {
      ...baseInfo,
      authenticated: true,
      user: { ...safeUser, roleAr: ROLE_LABELS_AR[authUser.role] || authUser.role },
      branches,
      groups,
      openShift: openShift || null,
    });
  }

  if (req.method === 'POST' && subpath === '/auth/login') {
    const body = await readJsonBody(req);
    const username = String(body.username || '').trim();
    const password = String(body.password || '');
    if (!username || !password) {
      throw new HttpError(400, 'MISSING_CREDENTIALS', 'يرجى إدخال اسم المستخدم وكلمة المرور');
    }

    const ip = extractClientIp(req);
    const rateKey = `staff:${tenant.slug}:${ip}:${username.toLowerCase()}`;
    checkAndConsumeAuthLimit(db, rateKey, { maxAttempts: 6, windowSeconds: 300, blockSeconds: 300 });

    const user = db.prepare(`
      SELECT * FROM users WHERE tenant_id = ? AND LOWER(username) = LOWER(?) AND is_active = 1
    `).get(tenant.id, username);

    if (!user || !verifyPassword(password, user.password_hash)) {
      throw new HttpError(401, 'INVALID_CREDENTIALS', 'اسم المستخدم أو كلمة المرور غير صحيحة');
    }

    resetAuthLimit(db, rateKey);

    const token = signToken({
      kind: 'staff',
      tenantId: tenant.id,
      userId: user.id,
      tv: Number(user.token_version || 1),
    });
    appendAuditLog(db, {
      tenantId: tenant.id,
      userId: user.id,
      username: user.username,
      action: 'STAFF_LOGIN',
      entity: 'users',
      entityId: user.id,
      details: { role: user.role },
    });

    const safeUser = {
      id: user.id,
      tenant_id: user.tenant_id,
      branch_id: user.branch_id,
      full_name: user.full_name,
      username: user.username,
      role: user.role,
      roleAr: ROLE_LABELS_AR[user.role] || user.role,
    };

    return sendJson(
      res,
      200,
      {
        authenticated: true,
        user: safeUser,
        effectiveModules: getEffectiveModules(tenant),
      },
      { 'Set-Cookie': buildCookieHeader('cp_staff_session', token) }
    );
  }

  if (req.method === 'POST' && subpath === '/auth/logout') {
    return sendJson(
      res,
      200,
      { authenticated: false },
      { 'Set-Cookie': clearCookieHeader('cp_staff_session') }
    );
  }

  if (req.method === 'POST' && subpath === '/auth/logout-all') {
    const user = requireAuth(req, db, tenant);
    db.prepare('UPDATE users SET token_version = token_version + 1 WHERE id = ? AND tenant_id = ?')
      .run(user.id, tenant.id);

    appendAuditLog(db, {
      tenantId: tenant.id,
      userId: user.id,
      username: user.username,
      action: 'STAFF_LOGOUT_ALL',
      entity: 'users',
      entityId: user.id,
      details: {},
    });

    return sendJson(
      res,
      200,
      { authenticated: false, revokedAll: true },
      { 'Set-Cookie': clearCookieHeader('cp_staff_session') }
    );
  }

  if (req.method === 'PUT' && subpath === '/package') {
    const user = requireAuth(req, db, tenant);
    requireRole(user, 'owner', 'admin');
    const body = await readJsonBody(req);
    const nextPlan = body.plan && PLANS[body.plan] ? body.plan : tenant.plan;
    const currentOverrides = JSON.parse(tenant.module_overrides || '{}');
    const nextOverrides = { ...currentOverrides };

    if (body.moduleOverrides && typeof body.moduleOverrides === 'object') {
      for (const mod of ALL_MODULES) {
        if (Object.prototype.hasOwnProperty.call(body.moduleOverrides, mod.key)) {
          if (body.moduleOverrides[mod.key] === null) {
            delete nextOverrides[mod.key];
          } else {
            nextOverrides[mod.key] = Boolean(body.moduleOverrides[mod.key]);
          }
        }
      }
    } else if (body.resetOverrides) {
      for (const k of Object.keys(nextOverrides)) delete nextOverrides[k];
    }

    db.prepare(`
      UPDATE tenants SET plan = ?, module_overrides = ? WHERE id = ?
    `).run(nextPlan, JSON.stringify(nextOverrides), tenant.id);

    const updatedTenant = db.prepare('SELECT * FROM tenants WHERE id = ?').get(tenant.id);
    const effectiveModules = getEffectiveModules(updatedTenant);

    if (internalRpc?.syncTenantToPrimary) {
      await internalRpc.syncTenantToPrimary(updatedTenant.slug, {
        plan: updatedTenant.plan,
        module_overrides: updatedTenant.module_overrides,
      }).catch(() => {});
    }

    appendAuditLog(db, {
      tenantId: tenant.id,
      userId: user.id,
      username: user.username,
      action: 'PACKAGE_UPDATED',
      entity: 'tenants',
      entityId: tenant.id,
      details: { plan: nextPlan, moduleOverrides: nextOverrides },
    });

    return sendJson(res, 200, {
      tenant: {
        id: updatedTenant.id,
        slug: updatedTenant.slug,
        plan: updatedTenant.plan,
        planMeta: PLANS[updatedTenant.plan],
        moduleOverrides: nextOverrides,
        effectiveModules,
      },
      effectiveModules,
    });
  }

  if (req.method === 'GET' && subpath === '/dashboard') {
    requireAuth(req, db, tenant);
    const url = new URL(req.url, 'http://localhost');
    const branchParam = url.searchParams.get('branchId');
    const branchId = branchParam && branchParam !== 'all' ? resolveTenantBranchId(db, tenant.id, branchParam) : null;
    const brStuClause = branchId ? 'AND branch_id = ?' : '';
    const brParams = branchId ? [tenant.id, branchId] : [tenant.id];

    const totalStudents = Number(db.prepare(`SELECT COUNT(*) AS c FROM students WHERE tenant_id = ? ${brStuClause}`).get(...brParams)?.c || 0);
    const activeStudents = Number(db.prepare(`SELECT COUNT(*) AS c FROM students WHERE tenant_id = ? AND status IN ('active', 'exempt') ${brStuClause}`).get(...brParams)?.c || 0);
    const totalCollected = Number(db.prepare(`SELECT COALESCE(SUM(amount), 0) AS s FROM payments WHERE tenant_id = ? ${brStuClause}`).get(...brParams)?.s || 0);
    const overdueBalance = Number(db.prepare(`
      SELECT COALESCE(SUM(i.amount - i.paid_amount), 0) AS s
      FROM invoices i
      JOIN students s ON s.id = i.student_id
      WHERE i.tenant_id = ? AND i.status IN ('unpaid', 'partial') AND s.status != 'exempt'
        ${branchId ? 'AND i.branch_id = ?' : ''}
    `).get(...brParams)?.s || 0);

    const todayPresent = Number(db.prepare(`
      SELECT COUNT(*) AS c
      FROM attendance_records ar
      JOIN attendance_sessions ats ON ats.id = ar.session_id
      WHERE ar.tenant_id = ? AND ar.status IN ('present', 'late', 'makeup') AND date(ar.scanned_at) = date('now')
        ${branchId ? 'AND ats.branch_id = ?' : ''}
    `).get(...brParams)?.c || 0);

    const openShift = getOpenShift(db, tenant.id, branchId);

    const recentActivity = db.prepare(`
      SELECT id, username, action, entity, entity_id, details_json, created_at
      FROM audit_logs
      WHERE tenant_id = ?
      ORDER BY id DESC
      LIMIT 12
    `).all(tenant.id);

    return sendJson(res, 200, {
      kpis: {
        totalStudents,
        activeStudents,
        todayPresent,
        totalCollected,
        overdueBalance,
        openShiftExpected: openShift ? Number(openShift.expected_cash) : 0,
      },
      recentActivity,
    });
  }

  return false;
}
