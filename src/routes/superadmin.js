import { ALL_MODULES, PLANS } from '../config.js';
import { withTransaction } from '../db/tx.js';
import { appendAuditLog } from '../security/audit.js';
import {
  buildCookieHeader,
  clearCookieHeader,
  hashPassword,
  parseCookies,
  signToken,
  verifyPassword,
  verifyToken,
} from '../security/crypto.js';
import { assertTenantActive, HttpError, requireSuperAdmin } from '../security/rbac.js';
import { isValidHexColor, normalizeSlug, parsePositiveInt, toCsvWithBom } from '../security/sanitize.js';
import { getEffectiveModules, parseOverrides } from '../services/modules.js';
import { readJsonBody, sendJson } from './http.js';

const RESERVED_SLUGS = new Set(['api', 'c', 'css', 'js', 'sw', 'app', 'portal', 'index', 'admin', 'uploads', 'data']);
const VALID_SUB_STATUSES = new Set(['active', 'trial', 'past_due', 'suspended']);
const VALID_PAYMENT_METHODS = new Set(['instapay', 'vodafone_cash', 'cash', 'bank_transfer']);

function appendPlatformAudit(db, { adminUsername, action, targetSlug = '', details = {} }) {
  db.prepare(`
    INSERT INTO platform_audit_logs (admin_username, action, target_slug, details_json)
    VALUES (?, ?, ?, ?)
  `).run(
    String(adminUsername || 'system'),
    String(action),
    String(targetSlug || ''),
    JSON.stringify(details || {})
  );
}

function buildEnrichedTenants(db) {
  const rows = db.prepare(`
    SELECT
      t.*,
      (SELECT full_name FROM users u WHERE u.tenant_id = t.id AND u.role IN ('owner', 'admin') ORDER BY CASE WHEN u.role = 'owner' THEN 0 ELSE 1 END, u.id ASC LIMIT 1) AS owner_name,
      (SELECT username FROM users u WHERE u.tenant_id = t.id AND u.role IN ('owner', 'admin') ORDER BY CASE WHEN u.role = 'owner' THEN 0 ELSE 1 END, u.id ASC LIMIT 1) AS owner_username,
      (SELECT COUNT(*) FROM students s WHERE s.tenant_id = t.id) AS students_count,
      (SELECT COUNT(*) FROM branches b WHERE b.tenant_id = t.id) AS branches_count,
      (SELECT COUNT(*) FROM users u WHERE u.tenant_id = t.id) AS users_count,
      (SELECT COALESCE(SUM(sp.amount_egp), 0) FROM subscription_payments sp WHERE sp.tenant_id = t.id) AS total_paid_egp
    FROM tenants t
    ORDER BY t.is_demo ASC, t.id DESC
  `).all();

  return rows.map((t) => {
    const planMeta = PLANS[t.plan] || PLANS.pro;
    const moduleOverrides = parseOverrides(t.module_overrides);
    const effectiveModules = getEffectiveModules(t);
    const activeModulesCount = Object.values(effectiveModules).filter(Boolean).length;
    const monthlyPriceEgp = t.monthly_price_egp !== null && t.monthly_price_egp !== undefined
      ? Number(t.monthly_price_egp)
      : null;
    const effectivePriceEgp = monthlyPriceEgp !== null ? monthlyPriceEgp : Number(planMeta.priceEgp || 0);

    return {
      id: t.id,
      slug: t.slug,
      brandName: t.brand_name,
      subject: t.subject || '',
      whatsapp: t.whatsapp || '',
      primaryColor: t.primary_color,
      accentColor: t.accent_color,
      plan: t.plan,
      planNameAr: planMeta.nameAr,
      monthlyPriceEgp,
      effectivePriceEgp,
      subscriptionStatus: t.subscription_status || 'active',
      subscriptionExpiresAt: t.subscription_expires_at || null,
      adminNotes: t.admin_notes || '',
      isDemo: Boolean(t.is_demo),
      createdAt: t.created_at,
      ownerName: t.owner_name || '',
      ownerUsername: t.owner_username || '',
      studentsCount: Number(t.students_count || 0),
      branchesCount: Number(t.branches_count || 0),
      usersCount: Number(t.users_count || 0),
      activeModulesCount,
      moduleOverrides,
      effectiveModules,
      totalPaidEgp: Number(t.total_paid_egp || 0),
    };
  });
}

function getEnrichedTenantById(db, tenantId) {
  return buildEnrichedTenants(db).find((t) => Number(t.id) === Number(tenantId)) || null;
}

function computeNextExpiryDate(db, currentExpiry, periodMonths) {
  const modifier = `+${periodMonths} months`;
  const row = db.prepare(`
    SELECT date(
      CASE
        WHEN ? IS NOT NULL AND ? != '' AND date(?) > date('now') THEN date(?)
        ELSE date('now')
      END,
      ?
    ) AS next_date
  `).get(currentExpiry, currentExpiry, currentExpiry, currentExpiry, modifier);
  return row.next_date;
}

function sanitizeOverridesInput(rawOverrides) {
  const clean = {};
  if (!rawOverrides || typeof rawOverrides !== 'object') return clean;
  for (const mod of ALL_MODULES) {
    if (Object.prototype.hasOwnProperty.call(rawOverrides, mod.key)) {
      if (rawOverrides[mod.key] !== null && rawOverrides[mod.key] !== undefined) {
        clean[mod.key] = Boolean(rawOverrides[mod.key]);
      }
    }
  }
  return clean;
}

export async function handleSuperAdminRoutes({ req, res, db, pathname }) {
  // 1. Check current super-admin session
  if (req.method === 'GET' && pathname === '/api/superadmin/me') {
    const cookies = parseCookies(req.headers.cookie || '');
    const rawToken = cookies.cp_superadmin_session || (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    const payload = verifyToken(rawToken);
    if (!payload || payload.kind !== 'superadmin' || !payload.adminId) {
      return sendJson(res, 200, { authenticated: false, admin: null });
    }
    const admin = db.prepare('SELECT id, username, full_name FROM platform_admins WHERE id = ?').get(payload.adminId);
    if (!admin) {
      return sendJson(res, 200, { authenticated: false, admin: null });
    }
    return sendJson(res, 200, {
      authenticated: true,
      admin: {
        id: admin.id,
        username: admin.username,
        fullName: admin.full_name,
      },
    });
  }

  // 2. Super-admin login
  if (req.method === 'POST' && pathname === '/api/superadmin/login') {
    const body = await readJsonBody(req);
    const username = String(body.username || '').trim();
    const password = String(body.password || '');
    if (!username || !password) {
      throw new HttpError(400, 'MISSING_CREDENTIALS', 'يرجى إدخال اسم المستخدم وكلمة المرور');
    }

    const admin = db.prepare('SELECT * FROM platform_admins WHERE LOWER(username) = LOWER(?)').get(username);
    if (!admin || !verifyPassword(password, admin.password_hash)) {
      throw new HttpError(401, 'INVALID_CREDENTIALS', 'بيانات الدخول غير صحيحة');
    }

    const token = signToken({ kind: 'superadmin', adminId: admin.id, username: admin.username });
    appendPlatformAudit(db, {
      adminUsername: admin.username,
      action: 'SUPERADMIN_LOGIN',
      details: { username: admin.username },
    });

    return sendJson(
      res,
      200,
      {
        authenticated: true,
        admin: {
          id: admin.id,
          username: admin.username,
          fullName: admin.full_name,
        },
      },
      { 'Set-Cookie': buildCookieHeader('cp_superadmin_session', token) }
    );
  }

  // 3. Super-admin logout
  if (req.method === 'POST' && pathname === '/api/superadmin/logout') {
    return sendJson(
      res,
      200,
      { authenticated: false },
      { 'Set-Cookie': clearCookieHeader('cp_superadmin_session') }
    );
  }

  // 4. Change super-admin password
  if (req.method === 'POST' && pathname === '/api/superadmin/password') {
    const admin = requireSuperAdmin(req, db);
    const body = await readJsonBody(req);
    const currentPassword = String(body.currentPassword || '');
    const newPassword = String(body.newPassword || '');

    if (!currentPassword || newPassword.length < 6) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'كلمة المرور الجديدة يجب أن تكون 6 أحرف على الأقل');
    }

    const adminRow = db.prepare('SELECT * FROM platform_admins WHERE id = ?').get(admin.id);
    if (!adminRow || !verifyPassword(currentPassword, adminRow.password_hash)) {
      throw new HttpError(401, 'INVALID_CREDENTIALS', 'كلمة المرور الحالية غير صحيحة');
    }

    db.prepare('UPDATE platform_admins SET password_hash = ? WHERE id = ?').run(hashPassword(newPassword), admin.id);
    appendPlatformAudit(db, {
      adminUsername: admin.username,
      action: 'SUPERADMIN_PASSWORD_CHANGED',
    });

    return sendJson(res, 200, { ok: true, message: 'تم تحديث كلمة المرور بنجاح' });
  }

  // 5. Platform Overview (KPIs, MRR, Plan Breakdown, Tenants, Payments, Expiring, Audit Logs)
  if (req.method === 'GET' && pathname === '/api/superadmin/overview') {
    requireSuperAdmin(req, db);
    const url = new URL(req.url, 'http://localhost');
    const q = String(url.searchParams.get('q') || '').trim().toLowerCase();
    const planFilter = String(url.searchParams.get('plan') || 'all').trim().toLowerCase();
    const statusFilter = String(url.searchParams.get('status') || 'all').trim().toLowerCase();
    const typeFilter = String(url.searchParams.get('type') || 'all').trim().toLowerCase();

    const allTenants = buildEnrichedTenants(db);

    const todayRow = db.prepare("SELECT date('now') AS today, date('now', '+7 days') AS plus7").get();
    const todayStr = todayRow.today;
    const plus7Str = todayRow.plus7;

    const expiringSoon = allTenants
      .filter((t) => {
        if (t.isDemo) return false;
        if (t.subscriptionStatus === 'past_due') return true;
        if (t.subscriptionStatus === 'suspended') return false;
        return Boolean(t.subscriptionExpiresAt && String(t.subscriptionExpiresAt).slice(0, 10) <= plus7Str);
      })
      .map((t) => ({
        ...t,
        isOverdue:
          t.subscriptionStatus === 'past_due' ||
          Boolean(t.subscriptionExpiresAt && String(t.subscriptionExpiresAt).slice(0, 10) < todayStr),
      }))
      .sort((a, b) => String(a.subscriptionExpiresAt || '9999-12-31').localeCompare(String(b.subscriptionExpiresAt || '9999-12-31')));

    let realTenants = 0;
    let demoTenants = 0;
    let activeTenants = 0;
    let trialTenants = 0;
    let pastDueTenants = 0;
    let suspendedTenants = 0;
    let realMrrEgp = 0;
    let allActiveMrrEgp = 0;

    for (const t of allTenants) {
      if (t.isDemo) demoTenants += 1;
      else realTenants += 1;

      if (t.subscriptionStatus === 'active') {
        if (!t.isDemo) {
          activeTenants += 1;
          realMrrEgp += t.effectivePriceEgp;
        }
        allActiveMrrEgp += t.effectivePriceEgp;
      } else if (!t.isDemo && t.subscriptionStatus === 'trial') {
        trialTenants += 1;
      } else if (!t.isDemo && t.subscriptionStatus === 'past_due') {
        pastDueTenants += 1;
      } else if (!t.isDemo && t.subscriptionStatus === 'suspended') {
        suspendedTenants += 1;
      }
    }

    const totalCollectedEgp = Number(
      db.prepare(`
        SELECT COALESCE(SUM(sp.amount_egp), 0) AS s
        FROM subscription_payments sp
        JOIN tenants t ON t.id = sp.tenant_id
        WHERE t.is_demo = 0
      `).get()?.s || 0
    );
    const totalStudents = Number(
      db.prepare(`
        SELECT COUNT(*) AS c
        FROM students s
        JOIN tenants t ON t.id = s.tenant_id
        WHERE t.is_demo = 0
      `).get()?.c || 0
    );
    const totalBranches = Number(
      db.prepare(`
        SELECT COUNT(*) AS c
        FROM branches b
        JOIN tenants t ON t.id = b.tenant_id
        WHERE t.is_demo = 0
      `).get()?.c || 0
    );
    const totalUsers = Number(
      db.prepare(`
        SELECT COUNT(*) AS c
        FROM users u
        JOIN tenants t ON t.id = u.tenant_id
        WHERE t.is_demo = 0
      `).get()?.c || 0
    );
    const totalReceipts = Number(
      db.prepare(`
        SELECT COUNT(*) AS c
        FROM payments p
        JOIN tenants t ON t.id = p.tenant_id
        WHERE t.is_demo = 0
      `).get()?.c || 0
    );

    const planBreakdown = ['basic', 'pro', 'enterprise'].map((planKey) => {
      const meta = PLANS[planKey];
      const inPlan = allTenants.filter((t) => !t.isDemo && t.plan === planKey);
      const mrrEgp = inPlan
        .filter((t) => t.subscriptionStatus === 'active')
        .reduce((sum, t) => sum + t.effectivePriceEgp, 0);
      const sharePct = realMrrEgp > 0
        ? Math.round((mrrEgp / realMrrEgp) * 100)
        : (realTenants > 0 ? Math.round((inPlan.length / realTenants) * 100) : 0);
      return {
        plan: planKey,
        nameAr: meta.nameAr,
        priceEgp: meta.priceEgp,
        count: inPlan.length,
        mrrEgp,
        sharePct,
      };
    });

    const filteredTenants = allTenants.filter((t) => {
      if (planFilter !== 'all' && t.plan !== planFilter) return false;
      if (statusFilter !== 'all' && t.subscriptionStatus !== statusFilter) return false;
      if ((typeFilter === 'live' || typeFilter === 'real') && t.isDemo) return false;
      if (typeFilter === 'demo' && !t.isDemo) return false;
      if (q) {
        const hay = `${t.brandName} ${t.slug} ${t.subject} ${t.whatsapp} ${t.ownerName} ${t.ownerUsername}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const recentPayments = db.prepare(`
      SELECT sp.*, t.slug AS tenant_slug, t.brand_name AS tenant_brand_name
      FROM subscription_payments sp
      JOIN tenants t ON t.id = sp.tenant_id
      WHERE t.is_demo = 0
      ORDER BY sp.id DESC
      LIMIT 25
    `).all().map((p) => ({
      id: p.id,
      tenantId: p.tenant_id,
      tenantSlug: p.tenant_slug,
      tenantBrandName: p.tenant_brand_name,
      amountEgp: Number(p.amount_egp),
      plan: p.plan,
      planNameAr: PLANS[p.plan]?.nameAr || p.plan,
      paymentMethod: p.payment_method,
      periodMonths: Number(p.period_months || 1),
      notes: p.notes || '',
      recordedBy: p.recorded_by,
      paidAt: p.paid_at,
    }));

    const auditLogs = db.prepare(`
      SELECT id, admin_username, action, target_slug, details_json, created_at
      FROM platform_audit_logs
      ORDER BY id DESC
      LIMIT 30
    `).all().map((l) => {
      let details = {};
      try {
        details = JSON.parse(l.details_json || '{}');
      } catch {
        details = {};
      }
      return {
        id: l.id,
        adminUsername: l.admin_username,
        action: l.action,
        targetSlug: l.target_slug,
        details,
        createdAt: l.created_at,
      };
    });

    return sendJson(res, 200, {
      kpis: {
        totalTenants: allTenants.length,
        realTenants,
        demoTenants,
        activeTenants,
        trialTenants,
        pastDueTenants,
        suspendedTenants,
        realMrrEgp,
        allActiveMrrEgp,
        arrEgp: realMrrEgp * 12,
        totalCollectedEgp,
        totalStudents,
        totalBranches,
        totalUsers,
        totalReceipts,
        expiringSoonCount: expiringSoon.length,
      },
      planBreakdown,
      tenants: filteredTenants,
      recentPayments,
      expiringSoon,
      auditLogs,
      plans: PLANS,
      modules: ALL_MODULES,
    });
  }

  // 6. Create new tenant client manually
  if (req.method === 'POST' && pathname === '/api/superadmin/tenants') {
    const admin = requireSuperAdmin(req, db);
    const body = await readJsonBody(req);

    const brandName = String(body.brandName || '').trim();
    const slug = normalizeSlug(body.slug || '');
    const subject = String(body.subject || 'مواد تعليمية').trim();
    const whatsapp = String(body.whatsapp || '').trim();
    const primaryColor = isValidHexColor(body.primaryColor, '#0f766e');
    const accentColor = isValidHexColor(body.accentColor, '#d97706');
    const plan = PLANS[body.plan] ? body.plan : 'pro';
    const subscriptionStatus = VALID_SUB_STATUSES.has(body.subscriptionStatus) ? body.subscriptionStatus : 'active';
    const periodMonths = parsePositiveInt(body.periodMonths ?? body.months ?? 1) || 1;
    if (periodMonths > 36) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'عدد شهور الاشتراك يجب أن يكون بين 1 و 36 شهراً');
    }

    let monthlyPriceEgp = null;
    if (body.monthlyPriceEgp !== undefined && body.monthlyPriceEgp !== null && String(body.monthlyPriceEgp).trim() !== '') {
      const parsedPrice = Number(body.monthlyPriceEgp);
      if (!Number.isFinite(parsedPrice) || parsedPrice < 0) {
        throw new HttpError(400, 'VALIDATION_ERROR', 'السعر الشهري غير صالح');
      }
      monthlyPriceEgp = parsedPrice;
    }

    const ownerName = String(body.ownerName || '').trim();
    const ownerUsername = String(body.ownerUsername || '').trim().toLowerCase();
    const ownerPassword = String(body.ownerPassword || '');
    const adminNotes = String(body.adminNotes ?? body.notes ?? '').trim();
    const recordInitialPayment = Boolean(body.recordInitialPayment);
    const paymentMethod = VALID_PAYMENT_METHODS.has(body.paymentMethod) ? body.paymentMethod : 'instapay';

    if (!brandName || !slug || slug.length < 3 || !ownerName || !ownerUsername || ownerPassword.length < 4) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'يرجى استكمال اسم السنتر، الرابط (3 أحرف+)، وبيانات مدير السنتر وكلمة مرور 4 أحرف+');
    }
    if (RESERVED_SLUGS.has(slug)) {
      throw new HttpError(409, 'SLUG_RESERVED', 'هذا الرابط محجوز للنظام');
    }
    const existing = db.prepare('SELECT id FROM tenants WHERE slug = ?').get(slug);
    if (existing) {
      throw new HttpError(409, 'SLUG_TAKEN', 'هذا الرابط المختصر مستخدم بالفعل');
    }

    const overrides = sanitizeOverridesInput(body.moduleOverrides);
    const rawBranches = Array.isArray(body.branches)
      ? body.branches
      : String(body.branches || 'الفرع الرئيسي')
          .split(/[\n,،]+/)
          .map((s) => s.trim())
          .filter(Boolean);
    const branchNames = rawBranches.length > 0 ? rawBranches : ['الفرع الرئيسي'];

    const passHash = hashPassword(ownerPassword);
    const expiresAt = computeNextExpiryDate(db, null, periodMonths);

    const tenantId = withTransaction(db, () => {
      const newTenantId = db.prepare(`
        INSERT INTO tenants (
          slug, brand_name, subject, whatsapp, primary_color, accent_color,
          plan, module_overrides, is_demo, subscription_status, monthly_price_egp,
          subscription_expires_at, admin_notes
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)
      `).run(
        slug,
        brandName,
        subject,
        whatsapp,
        primaryColor,
        accentColor,
        plan,
        JSON.stringify(overrides),
        subscriptionStatus,
        monthlyPriceEgp,
        expiresAt,
        adminNotes
      ).lastInsertRowid;

      let firstBranchId = null;
      for (const bName of branchNames) {
        const bId = db.prepare(`
          INSERT INTO branches (tenant_id, name, address, phone)
          VALUES (?, ?, ?, ?)
        `).run(newTenantId, bName, bName, whatsapp).lastInsertRowid;
        if (!firstBranchId) firstBranchId = bId;
      }

      const ownerId = db.prepare(`
        INSERT INTO users (tenant_id, branch_id, full_name, username, password_hash, role, payout_mode, payout_value)
        VALUES (?, ?, ?, ?, ?, 'owner', 'fixed', 0)
      `).run(newTenantId, firstBranchId, ownerName, ownerUsername, passHash).lastInsertRowid;

      const roomId = db.prepare(`
        INSERT INTO rooms (tenant_id, branch_id, name, capacity, floor, equipment)
        VALUES (?, ?, 'القاعة الرئيسية 1', 50, 'الدور الأول', 'سبورة + بروجكتور')
      `).run(newTenantId, firstBranchId).lastInsertRowid;

      db.prepare(`
        INSERT INTO groups (tenant_id, branch_id, room_id, instructor_id, name, grade, max_capacity, monthly_fee)
        VALUES (?, ?, ?, ?, 'المجموعة الأولى — عام', '3 ثانوي', 50, 350)
      `).run(newTenantId, firstBranchId, roomId, ownerId);

      const welcomeBody = `أهلاً بالطالب {student_name} في ${brandName} — نتمنى لك عاماً دراسياً موفقاً.`;
      db.prepare(`
        INSERT INTO crm_templates (tenant_id, title, category, body)
        VALUES (?, 'رسالة ترحيب بالانضمام', 'general', ?)
      `).run(newTenantId, welcomeBody);

      if (recordInitialPayment) {
        const unitPrice = monthlyPriceEgp !== null ? monthlyPriceEgp : Number(PLANS[plan].priceEgp || 0);
        const totalPay = unitPrice * periodMonths;
        if (totalPay > 0) {
          db.prepare(`
            INSERT INTO subscription_payments (tenant_id, amount_egp, plan, payment_method, period_months, notes, recorded_by)
            VALUES (?, ?, ?, ?, ?, ?, ?)
          `).run(
            newTenantId,
            totalPay,
            plan,
            paymentMethod,
            periodMonths,
            'دفعة تأسيس وتفعيل الاشتراك المبدئي',
            admin.username
          );
        }
      }

      appendAuditLog(db, {
        tenantId: newTenantId,
        userId: ownerId,
        username: admin.username,
        action: 'TENANT_CREATED_BY_ADMIN',
        entity: 'tenants',
        entityId: newTenantId,
        details: { slug, plan, subscriptionStatus, periodMonths },
      });

      appendPlatformAudit(db, {
        adminUsername: admin.username,
        action: 'TENANT_CREATED_BY_ADMIN',
        targetSlug: slug,
        details: { brandName, plan, subscriptionStatus, periodMonths, recordInitialPayment },
      });

      return newTenantId;
    });

    const createdTenant = getEnrichedTenantById(db, tenantId);
    return sendJson(res, 201, {
      tenant: createdTenant,
      redirectUrl: `/c/${slug}`,
    });
  }

  // 7. Export all tenants CSV with BOM & formula guard
  if (req.method === 'GET' && pathname === '/api/superadmin/export/csv') {
    const admin = requireSuperAdmin(req, db);
    const tenants = buildEnrichedTenants(db);

    const headers = [
      'ID',
      'Slug',
      'Brand Name',
      'Subject',
      'WhatsApp',
      'Plan',
      'Subscription Status',
      'Effective Monthly Price (EGP)',
      'Expires At',
      'Account Type',
      'Students',
      'Branches',
      'Users',
      'Total Paid (EGP)',
      'Owner Username',
      'Admin Notes',
    ];

    const rows = tenants.map((t) => [
      t.id,
      t.slug,
      t.brandName,
      t.subject,
      t.whatsapp,
      t.plan,
      t.subscriptionStatus,
      t.effectivePriceEgp,
      t.subscriptionExpiresAt || '',
      t.isDemo ? 'demo' : 'live',
      t.studentsCount,
      t.branchesCount,
      t.usersCount,
      t.totalPaidEgp,
      t.ownerUsername,
      t.adminNotes,
    ]);

    appendPlatformAudit(db, {
      adminUsername: admin.username,
      action: 'TENANT_CSV_EXPORTED',
      details: { count: tenants.length },
    });

    const csv = toCsvWithBom(headers, rows);
    res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="centerpro-tenants.csv"',
      'Cache-Control': 'no-store',
    });
    res.end(csv);
    return true;
  }

  // Tenant-specific routes: /api/superadmin/tenants/:id(/payments|/impersonate)?
  const tenantActionMatch = /^\/api\/superadmin\/tenants\/(\d+)(?:\/(payments|impersonate))?$/.exec(pathname);
  if (tenantActionMatch) {
    const admin = requireSuperAdmin(req, db);
    const tenantId = parsePositiveInt(tenantActionMatch[1]);
    const subAction = tenantActionMatch[2] || null;
    if (!tenantId) {
      throw new HttpError(400, 'INVALID_ID', 'معرف السنتر غير صالح');
    }

    const tenant = db.prepare('SELECT * FROM tenants WHERE id = ?').get(tenantId);
    if (!tenant) {
      throw new HttpError(404, 'TENANT_NOT_FOUND', 'المساحة التعليمية غير موجودة');
    }

    // 8. PATCH /api/superadmin/tenants/:id
    if (req.method === 'PATCH' && !subAction) {
      const body = await readJsonBody(req);

      const brandName = body.brandName !== undefined ? String(body.brandName || '').trim() : tenant.brand_name;
      if (!brandName) {
        throw new HttpError(400, 'VALIDATION_ERROR', 'اسم السنتر مطلوب');
      }

      const whatsapp = body.whatsapp !== undefined ? String(body.whatsapp || '').trim() : tenant.whatsapp;
      const primaryColor = body.primaryColor !== undefined
        ? isValidHexColor(body.primaryColor, tenant.primary_color)
        : tenant.primary_color;
      const accentColor = body.accentColor !== undefined
        ? isValidHexColor(body.accentColor, tenant.accent_color)
        : tenant.accent_color;

      let plan = tenant.plan;
      if (body.plan !== undefined) {
        if (!PLANS[body.plan]) {
          throw new HttpError(400, 'VALIDATION_ERROR', 'الباقة المختارة غير صالحة');
        }
        plan = body.plan;
      }

      let subscriptionStatus = tenant.subscription_status || 'active';
      if (body.subscriptionStatus !== undefined) {
        if (!VALID_SUB_STATUSES.has(body.subscriptionStatus)) {
          throw new HttpError(400, 'VALIDATION_ERROR', 'حالة الاشتراك غير صالحة');
        }
        subscriptionStatus = body.subscriptionStatus;
      }

      let monthlyPriceEgp = tenant.monthly_price_egp;
      if (body.monthlyPriceEgp !== undefined) {
        if (body.monthlyPriceEgp === null || String(body.monthlyPriceEgp).trim() === '') {
          monthlyPriceEgp = null;
        } else {
          const parsedPrice = Number(body.monthlyPriceEgp);
          if (!Number.isFinite(parsedPrice) || parsedPrice < 0) {
            throw new HttpError(400, 'VALIDATION_ERROR', 'السعر الشهري المخصص غير صالح');
          }
          monthlyPriceEgp = parsedPrice;
        }
      }

      let subscriptionExpiresAt = tenant.subscription_expires_at;
      if (body.subscriptionExpiresAt !== undefined) {
        const expRaw = body.subscriptionExpiresAt === null ? '' : String(body.subscriptionExpiresAt).trim();
        if (expRaw === '') {
          subscriptionExpiresAt = null;
        } else if (!/^\d{4}-\d{2}-\d{2}$/.test(expRaw)) {
          throw new HttpError(400, 'VALIDATION_ERROR', 'صيغة تاريخ الانتهاء يجب أن تكون YYYY-MM-DD');
        } else {
          subscriptionExpiresAt = expRaw;
        }
      }

      const adminNotes = body.adminNotes !== undefined ? String(body.adminNotes || '').trim() : tenant.admin_notes;

      let nextOverrides = parseOverrides(tenant.module_overrides);
      if (body.moduleOverrides !== undefined && body.moduleOverrides !== null) {
        if (typeof body.moduleOverrides !== 'object' || Array.isArray(body.moduleOverrides)) {
          throw new HttpError(400, 'VALIDATION_ERROR', 'صيغة تخصيص الموديولات غير صالحة');
        }
        nextOverrides = {};
        for (const mod of ALL_MODULES) {
          if (Object.prototype.hasOwnProperty.call(body.moduleOverrides, mod.key)) {
            if (body.moduleOverrides[mod.key] !== null && body.moduleOverrides[mod.key] !== undefined) {
              nextOverrides[mod.key] = Boolean(body.moduleOverrides[mod.key]);
            }
          }
        }
      }

      db.prepare(`
        UPDATE tenants
        SET brand_name = ?, whatsapp = ?, primary_color = ?, accent_color = ?,
            plan = ?, subscription_status = ?, monthly_price_egp = ?,
            subscription_expires_at = ?, admin_notes = ?, module_overrides = ?
        WHERE id = ?
      `).run(
        brandName,
        whatsapp,
        primaryColor,
        accentColor,
        plan,
        subscriptionStatus,
        monthlyPriceEgp,
        subscriptionExpiresAt,
        adminNotes,
        JSON.stringify(nextOverrides),
        tenant.id
      );

      appendPlatformAudit(db, {
        adminUsername: admin.username,
        action: 'TENANT_UPDATED_BY_ADMIN',
        targetSlug: tenant.slug,
        details: {
          plan,
          subscriptionStatus,
          monthlyPriceEgp,
          subscriptionExpiresAt,
          overridesCount: Object.keys(nextOverrides).length,
        },
      });

      const updated = getEnrichedTenantById(db, tenant.id);
      return sendJson(res, 200, { tenant: updated });
    }

    // 9. POST /api/superadmin/tenants/:id/payments
    if (req.method === 'POST' && subAction === 'payments') {
      if (Number(tenant.is_demo) === 1) {
        throw new HttpError(400, 'DEMO_TENANT_NO_BILLING', 'لا يمكن تسجيل تحصيل مالي على نسخة تجريبية (ديمو) — التحصيل للعملاء الفعليين فقط');
      }
      const body = await readJsonBody(req);
      const amountEgp = Number(body.amountEgp);
      if (!Number.isFinite(amountEgp) || amountEgp <= 0) {
        throw new HttpError(400, 'VALIDATION_ERROR', 'يرجى إدخال مبلغ تحصيل صحيح أكبر من صفر');
      }

      const plan = body.plan && PLANS[body.plan] ? body.plan : tenant.plan;
      const paymentMethod = VALID_PAYMENT_METHODS.has(body.paymentMethod) ? body.paymentMethod : 'vodafone_cash';
      const periodMonths = parsePositiveInt(body.periodMonths ?? 1);
      if (!periodMonths || periodMonths > 36) {
        throw new HttpError(400, 'VALIDATION_ERROR', 'عدد شهور التجديد يجب أن يكون بين 1 و 36');
      }
      const notes = String(body.notes || '').trim();

      const result = withTransaction(db, () => {
        const payId = db.prepare(`
          INSERT INTO subscription_payments (tenant_id, amount_egp, plan, payment_method, period_months, notes, recorded_by)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(tenant.id, amountEgp, plan, paymentMethod, periodMonths, notes, admin.username).lastInsertRowid;

        const nextExpiry = computeNextExpiryDate(db, tenant.subscription_expires_at, periodMonths);
        db.prepare(`
          UPDATE tenants
          SET subscription_status = 'active', subscription_expires_at = ?, plan = ?
          WHERE id = ?
        `).run(nextExpiry, plan, tenant.id);

        appendPlatformAudit(db, {
          adminUsername: admin.username,
          action: 'SUBSCRIPTION_PAYMENT_RECORDED',
          targetSlug: tenant.slug,
          details: { amountEgp, plan, paymentMethod, periodMonths, nextExpiry },
        });

        const payment = db.prepare('SELECT * FROM subscription_payments WHERE id = ?').get(payId);
        return payment;
      });

      const updatedTenant = getEnrichedTenantById(db, tenant.id);
      return sendJson(res, 201, {
        payment: {
          id: result.id,
          tenantId: result.tenant_id,
          amountEgp: Number(result.amount_egp),
          plan: result.plan,
          paymentMethod: result.payment_method,
          periodMonths: Number(result.period_months),
          notes: result.notes,
          recordedBy: result.recorded_by,
          paidAt: result.paid_at,
        },
        tenant: updatedTenant,
      });
    }

    // 10. POST /api/superadmin/tenants/:id/impersonate
    if (req.method === 'POST' && subAction === 'impersonate') {
      assertTenantActive(tenant);

      const owner = db.prepare(`
        SELECT id, tenant_id, branch_id, full_name, username, role
        FROM users
        WHERE tenant_id = ? AND is_active = 1
        ORDER BY CASE WHEN role = 'owner' THEN 0 WHEN role = 'admin' THEN 1 ELSE 2 END, id ASC
        LIMIT 1
      `).get(tenant.id);

      if (!owner) {
        throw new HttpError(404, 'OWNER_NOT_FOUND', 'لا يوجد حساب مدير نشط لهذا السنتر');
      }

      const token = signToken({
        kind: 'staff',
        tenantId: tenant.id,
        userId: owner.id,
        impersonatedBy: admin.username,
      });

      appendPlatformAudit(db, {
        adminUsername: admin.username,
        action: 'TENANT_IMPERSONATED',
        targetSlug: tenant.slug,
        details: { ownerUsername: owner.username },
      });

      appendAuditLog(db, {
        tenantId: tenant.id,
        userId: owner.id,
        username: admin.username,
        action: 'TENANT_IMPERSONATED',
        entity: 'tenants',
        entityId: tenant.id,
        details: { ownerUsername: owner.username, by: admin.username },
      });

      return sendJson(
        res,
        200,
        {
          slug: tenant.slug,
          redirectUrl: `/c/${tenant.slug}`,
          user: {
            id: owner.id,
            username: owner.username,
            fullName: owner.full_name,
            role: owner.role,
          },
        },
        { 'Set-Cookie': buildCookieHeader('cp_staff_session', token) }
      );
    }

    // 11. DELETE /api/superadmin/tenants/:id
    if (req.method === 'DELETE' && !subAction) {
      withTransaction(db, () => {
        db.prepare('DELETE FROM tenants WHERE id = ?').run(tenant.id);
        appendPlatformAudit(db, {
          adminUsername: admin.username,
          action: 'TENANT_DELETED',
          targetSlug: tenant.slug,
          details: { brandName: tenant.brand_name, plan: tenant.plan },
        });
      });

      return sendJson(res, 200, {
        deleted: true,
        id: tenant.id,
        slug: tenant.slug,
      });
    }
  }

  return false;
}
