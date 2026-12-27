import { withTransaction } from '../db/tx.js';
import { appendAuditLog } from '../security/audit.js';

export function provisionTenantCore(db, {
  slug,
  brandName,
  subject = 'مواد تعليمية',
  whatsapp = '',
  primaryColor = '#0f766e',
  accentColor = '#d97706',
  plan = 'pro',
  moduleOverrides = {},
  isDemo = 0,
  subscriptionStatus = 'active',
  monthlyPriceEgp = null,
  subscriptionExpiresAt = null,
  adminNotes = '',
  branchNames = ['الفرع الرئيسي'],
  ownerName,
  ownerUsername,
  ownerPasswordHash,
  actorUsername = null,
  auditAction = 'TENANT_REGISTERED',
  auditDetails = {},
  explicitTenantId = null,
}) {
  const existing = db.prepare('SELECT * FROM tenants WHERE slug = ?').get(slug);
  if (existing) {
    const existingOwner = db.prepare(`
      SELECT id, tenant_id, branch_id, full_name, username, role, token_version
      FROM users WHERE tenant_id = ? ORDER BY id ASC LIMIT 1
    `).get(existing.id);
    return { tenant: existing, user: existingOwner, alreadyExisted: true };
  }

  const parsedExplicitId = Number(explicitTenantId);
  const useExplicitId =
    explicitTenantId !== null &&
    explicitTenantId !== undefined &&
    Number.isInteger(parsedExplicitId) &&
    parsedExplicitId > 0;

  return withTransaction(db, () => {
    const expiresSql = subscriptionExpiresAt || null;
    const overridesVal = typeof moduleOverrides === 'string' ? moduleOverrides : JSON.stringify(moduleOverrides || {});
    let tenantId;

    if (useExplicitId) {
      db.prepare(`
        INSERT INTO tenants (
          id, slug, brand_name, subject, whatsapp, primary_color, accent_color,
          plan, module_overrides, is_demo, subscription_status, monthly_price_egp,
          subscription_expires_at, admin_notes
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, date('now', '+30 days')), ?)
      `).run(
        parsedExplicitId,
        slug,
        brandName,
        subject,
        whatsapp,
        primaryColor,
        accentColor,
        plan,
        overridesVal,
        isDemo ? 1 : 0,
        subscriptionStatus,
        monthlyPriceEgp,
        expiresSql,
        adminNotes
      );
      tenantId = parsedExplicitId;
    } else {
      tenantId = db.prepare(`
        INSERT INTO tenants (
          slug, brand_name, subject, whatsapp, primary_color, accent_color,
          plan, module_overrides, is_demo, subscription_status, monthly_price_egp,
          subscription_expires_at, admin_notes
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, date('now', '+30 days')), ?)
      `).run(
        slug,
        brandName,
        subject,
        whatsapp,
        primaryColor,
        accentColor,
        plan,
        overridesVal,
        isDemo ? 1 : 0,
        subscriptionStatus,
        monthlyPriceEgp,
        expiresSql,
        adminNotes
      ).lastInsertRowid;
    }

    let firstBranchId = null;
    const safeBranches = Array.isArray(branchNames) && branchNames.length > 0 ? branchNames : ['الفرع الرئيسي'];
    for (const bName of safeBranches) {
      const bId = db.prepare(`
        INSERT INTO branches (tenant_id, name, address, phone)
        VALUES (?, ?, ?, ?)
      `).run(tenantId, bName, bName, whatsapp).lastInsertRowid;
      if (!firstBranchId) firstBranchId = bId;
    }

    const ownerId = db.prepare(`
      INSERT INTO users (tenant_id, branch_id, full_name, username, password_hash, role, payout_mode, payout_value)
      VALUES (?, ?, ?, ?, ?, 'owner', 'fixed', 0)
    `).run(tenantId, firstBranchId, ownerName, ownerUsername, ownerPasswordHash).lastInsertRowid;

    const roomId = db.prepare(`
      INSERT INTO rooms (tenant_id, branch_id, name, capacity, floor, equipment)
      VALUES (?, ?, 'القاعة الرئيسية 1', 50, 'الدور الأول', 'سبورة + بروجكتور')
    `).run(tenantId, firstBranchId).lastInsertRowid;

    db.prepare(`
      INSERT INTO groups (tenant_id, branch_id, room_id, instructor_id, name, grade, max_capacity, monthly_fee)
      VALUES (?, ?, ?, ?, 'المجموعة الأولى — عام', '3 ثانوي', 50, 350)
    `).run(tenantId, firstBranchId, roomId, ownerId);

    const welcomeBody = `أهلاً بالطالب {student_name} في ${brandName} — نتمنى لك عاماً دراسياً موفقاً.`;
    db.prepare(`
      INSERT INTO crm_templates (tenant_id, title, category, body)
      VALUES (?, 'رسالة ترحيب بالانضمام', 'general', ?)
    `).run(tenantId, welcomeBody);

    db.prepare(`
      INSERT INTO tenant_counters (tenant_id, counter_key, last_seq)
      VALUES (?, 'student_code', 1000), (?, 'permanent_barcode', 0)
      ON CONFLICT(tenant_id, counter_key) DO NOTHING
    `).run(tenantId, tenantId);

    appendAuditLog(db, {
      tenantId,
      userId: ownerId,
      username: actorUsername || ownerUsername,
      action: auditAction,
      entity: 'tenants',
      entityId: tenantId,
      details: { slug, plan, branches: safeBranches.length, ...auditDetails },
    });

    const tenant = db.prepare('SELECT * FROM tenants WHERE id = ?').get(tenantId);
    const user = db.prepare('SELECT id, tenant_id, branch_id, full_name, username, role, token_version FROM users WHERE id = ?').get(ownerId);
    return { tenant, user, alreadyExisted: false };
  });
}
