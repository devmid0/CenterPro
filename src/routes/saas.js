import { PLANS, ALL_MODULES } from '../config.js';
import { withTransaction } from '../db/tx.js';
import { buildCookieHeader, hashPassword, signToken } from '../security/crypto.js';
import { HttpError } from '../security/rbac.js';
import { isValidHexColor, normalizeSlug } from '../security/sanitize.js';
import { getEffectiveModules } from '../services/modules.js';
import { provisionTenantCore } from '../services/tenant-provisioning.js';
import { readJsonBody, sendJson } from './http.js';

const RESERVED_SLUGS = new Set(['api', 'c', 'css', 'js', 'sw', 'app', 'portal', 'index', 'admin', 'uploads', 'data']);

export async function handleSaasRoutes({ req, res, db, pathname, internalRpc }) {
  if (req.method === 'GET' && pathname === '/api/saas/demos') {
    const demos = db.prepare(`
      SELECT id, slug, brand_name, subject, whatsapp, primary_color, accent_color, plan
      FROM tenants
      WHERE is_demo = 1
      ORDER BY id ASC
    `).all();

    const mapped = demos.map((t) => {
      const planMeta = PLANS[t.plan] || PLANS.pro;
      const owner = db.prepare(`
        SELECT username, full_name FROM users WHERE tenant_id = ? AND role IN ('owner', 'admin') ORDER BY id ASC LIMIT 1
      `).get(t.id);
      const sampleStu = db.prepare(`
        SELECT student_code, portal_pin FROM students WHERE tenant_id = ? ORDER BY id ASC LIMIT 1
      `).get(t.id);
      const stuCount = db.prepare('SELECT COUNT(*) AS cnt FROM students WHERE tenant_id = ?').get(t.id)?.cnt || 0;
      const brCount = db.prepare('SELECT COUNT(*) AS cnt FROM branches WHERE tenant_id = ?').get(t.id)?.cnt || 0;
      return {
        slug: t.slug,
        brandName: t.brand_name,
        subject: t.subject,
        whatsapp: t.whatsapp,
        primaryColor: t.primary_color,
        accentColor: t.accent_color,
        plan: t.plan,
        planNameAr: planMeta.nameAr,
        priceEgp: planMeta.priceEgp,
        studentsCount: Number(stuCount),
        branchesCount: Number(brCount),
        demoCredentials: {
          username: owner?.username || 'admin',
          password: '123456',
          ownerName: owner?.full_name || '',
        },
        portalDemoStudent: sampleStu
          ? { code: sampleStu.student_code, pin: sampleStu.portal_pin }
          : null,
      };
    });

    return sendJson(res, 200, { demos: mapped, plans: PLANS, modules: ALL_MODULES });
  }

  if (req.method === 'GET' && pathname === '/api/saas/slug-check') {
    const url = new URL(req.url, 'http://localhost');
    const normalizedSlug = normalizeSlug(url.searchParams.get('slug') || '');
    if (!normalizedSlug || normalizedSlug.length < 3) {
      return sendJson(res, 200, {
        available: false,
        normalizedSlug,
        reason: 'يجب أن يكون الرابط المختصر 3 أحرف إنجليزية أو أرقام على الأقل',
      });
    }
    if (RESERVED_SLUGS.has(normalizedSlug)) {
      return sendJson(res, 200, {
        available: false,
        normalizedSlug,
        reason: 'هذا الاسم محجوز للنظام — اختر اسماً آخر',
      });
    }
    const exists = db.prepare('SELECT id FROM tenants WHERE slug = ?').get(normalizedSlug);
    return sendJson(res, 200, {
      available: !exists,
      normalizedSlug,
      reason: exists ? 'هذا الرابط مستخدم بالفعل — جرب إضافة رقم أو مدينة' : 'الرابط متاح وجاهز للإنشاء فوراً',
    });
  }

  if (req.method === 'POST' && pathname === '/api/saas/register') {
    const body = await readJsonBody(req);
    const brandName = String(body.brandName || '').trim();
    const slug = normalizeSlug(body.slug || '');
    const subject = String(body.subject || 'مواد تعليمية').trim();
    const whatsapp = String(body.whatsapp || '').trim();
    const primaryColor = isValidHexColor(body.primaryColor, '#0f766e');
    const accentColor = isValidHexColor(body.accentColor, '#d97706');
    const plan = PLANS[body.plan] ? body.plan : 'pro';
    const ownerName = String(body.ownerName || '').trim();
    const ownerUsername = String(body.ownerUsername || '').trim().toLowerCase();
    const ownerPassword = String(body.ownerPassword || '');

    if (!brandName || !slug || slug.length < 3 || !ownerName || !ownerUsername || ownerPassword.length < 4) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'يرجى استكمال جميع البيانات المطلوبة (اسم السنتر، الرابط، بيانات المدير وكلمة مرور 4 أحرف+)');
    }
    if (RESERVED_SLUGS.has(slug)) {
      throw new HttpError(409, 'SLUG_RESERVED', 'هذا الرابط محجوز للنظام');
    }
    const existing = db.prepare('SELECT id FROM tenants WHERE slug = ?').get(slug);
    if (existing) {
      throw new HttpError(409, 'SLUG_TAKEN', 'هذا الرابط المختصر مستخدم بالفعل');
    }

    const overrides = {};
    if (body.moduleOverrides && typeof body.moduleOverrides === 'object') {
      for (const mod of ALL_MODULES) {
        if (Object.prototype.hasOwnProperty.call(body.moduleOverrides, mod.key)) {
          overrides[mod.key] = Boolean(body.moduleOverrides[mod.key]);
        }
      }
    }

    const rawBranches = Array.isArray(body.branches)
      ? body.branches
      : String(body.branches || 'الفرع الرئيسي')
          .split(/[\n,،]+/)
          .map((s) => s.trim())
          .filter(Boolean);
    const branchNames = rawBranches.length > 0 ? rawBranches : ['الفرع الرئيسي'];

    const passHash = hashPassword(ownerPassword);

    const provisionPayload = {
      slug,
      brandName,
      subject,
      whatsapp,
      primaryColor,
      accentColor,
      plan,
      moduleOverrides: overrides,
      isDemo: 0,
      subscriptionStatus: 'active',
      branchNames,
      ownerName,
      ownerUsername,
      ownerPasswordHash: passHash,
      auditAction: 'TENANT_REGISTERED',
    };

    const created = provisionTenantCore(db, provisionPayload);

    let sessionTenantId = Number(created.tenant.id);
    let sessionUserId = Number(created.user.id);
    let sessionBranchId = Number(created.user.branch_id);
    let sessionTv = Number(created.user.token_version || 1);

    if (internalRpc?.provisionTenant) {
      try {
        const remote = await internalRpc.provisionTenant(slug, {
          ...provisionPayload,
          explicitTenantId: created.tenant.id,
        });
        if (remote?.tenant?.id && remote?.user?.id) {
          sessionTenantId = Number(remote.tenant.id);
          sessionUserId = Number(remote.user.id);
          sessionBranchId = Number(remote.user.branch_id ?? sessionBranchId);
          sessionTv = Number(remote.user.token_version || 1);
        }
      } catch (err) {
        withTransaction(db, () => {
          db.prepare('DELETE FROM tenants WHERE id = ?').run(created.tenant.id);
        });
        throw err;
      }
    }

    const token = signToken({
      kind: 'staff',
      tenantId: sessionTenantId,
      userId: sessionUserId,
      tv: sessionTv,
    });
    return sendJson(
      res,
      201,
      {
        tenant: {
          id: sessionTenantId,
          slug: created.tenant.slug,
          brandName: created.tenant.brand_name,
          plan: created.tenant.plan,
          primaryColor: created.tenant.primary_color,
          accentColor: created.tenant.accent_color,
          effectiveModules: getEffectiveModules(created.tenant),
        },
        user: {
          id: sessionUserId,
          tenant_id: sessionTenantId,
          branch_id: sessionBranchId,
          full_name: created.user.full_name,
          username: created.user.username,
          role: created.user.role,
        },
        redirectUrl: `/c/${created.tenant.slug}`,
      },
      { 'Set-Cookie': buildCookieHeader('cp_staff_session', token) }
    );
  }

  return false;
}
