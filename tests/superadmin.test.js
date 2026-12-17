import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDatabase } from '../src/db/database.js';
import { seedDatabase } from '../src/db/seed.js';
import { configureRuntime } from '../src/runtime.js';
import { startTestApp, TestClient } from './helper.js';

test('Super-Admin Command Center: auth isolation, MRR/KPIs, tenant CRUD, suspension, payments, impersonation, CSV, audit immutability & password change', async () => {
  const ctx = await startTestApp();
  try {
    const founder = new TestClient(ctx.baseUrl);
    const staffClient = new TestClient(ctx.baseUrl);

    // 0. Admin HTML page is served on /admin
    const adminHtmlRes = await founder.request('/admin');
    assert.equal(adminHtmlRes.status, 200);
    assert.ok(adminHtmlRes.data.includes('sa-login-screen'));

    // 1. Unauthenticated /me returns false; /overview returns 401
    const meBefore = await founder.request('/api/superadmin/me');
    assert.equal(meBefore.status, 200);
    assert.equal(meBefore.data.authenticated, false);

    const overviewUnauth = await founder.request('/api/superadmin/overview');
    assert.equal(overviewUnauth.status, 401);

    // Auth isolation: Tenant staff cookie MUST be rejected on /api/superadmin/overview with 401
    const staffLogin = await staffClient.loginStaff('altafawok', 'admin', '123456');
    assert.equal(staffLogin.status, 200);
    const staffToSuper = await staffClient.request('/api/superadmin/overview');
    assert.equal(staffToSuper.status, 401);

    // Also verify passing staff cookie as Bearer token fails with 401
    const staffBearerRes = await founder.request('/api/superadmin/overview', {
      headers: { Authorization: `Bearer ${staffClient.cookies.get('cp_staff_session')}` },
    });
    assert.equal(staffBearerRes.status, 401);

    // 2. Founder login (elalfy / admin123)
    const loginRes = await founder.request('/api/superadmin/login', {
      method: 'POST',
      body: { username: 'elalfy', password: 'admin123' },
    });
    assert.equal(loginRes.status, 200);
    assert.equal(loginRes.data.authenticated, true);
    assert.equal(loginRes.data.admin.username, 'elalfy');

    const meAfter = await founder.request('/api/superadmin/me');
    assert.equal(meAfter.status, 200);
    assert.equal(meAfter.data.authenticated, true);
    assert.equal(meAfter.data.admin.username, 'elalfy');

    // 3. Overview KPIs, MRR, and strict exclusion of demo tenants from financial totals
    const ov1 = await founder.request('/api/superadmin/overview');
    assert.equal(ov1.status, 200);
    assert.equal(ov1.data.kpis.totalTenants, 3);
    assert.equal(ov1.data.kpis.demoTenants, 3);
    assert.equal(ov1.data.kpis.realTenants, 0);
    assert.equal(ov1.data.kpis.realMrrEgp, 0);
    assert.equal(ov1.data.kpis.totalCollectedEgp, 0);
    assert.equal(ov1.data.kpis.totalStudents, 0);
    assert.equal(ov1.data.recentPayments.length, 0);
    assert.equal(ov1.data.planBreakdown.length, 3);
    assert.ok(ov1.data.planBreakdown.every((p) => p.count === 0 && p.mrrEgp === 0));

    // Demo tenants cannot be billed with subscription payments
    const demoTenant = ov1.data.tenants.find((t) => t.isDemo);
    const demoPayRes = await founder.request(`/api/superadmin/tenants/${demoTenant.id}/payments`, {
      method: 'POST',
      body: { amountEgp: 350, plan: demoTenant.plan, paymentMethod: 'cash', periodMonths: 1 },
    });
    assert.equal(demoPayRes.status, 400);
    assert.equal(demoPayRes.data.error.code, 'DEMO_TENANT_NO_BILLING');

    const ovLiveEmpty = await founder.request('/api/superadmin/overview?type=live');
    assert.equal(ovLiveEmpty.status, 200);
    assert.equal(ovLiveEmpty.data.tenants.length, 0);

    // 4. Manual client creation with initial payment
    const createRes = await founder.request('/api/superadmin/tenants', {
      method: 'POST',
      body: {
        brandName: '=HYPERLINK("http://evil.local","سنتر الأمل")',
        slug: 'alamal-center',
        subject: 'فيزياء وكيمياء',
        whatsapp: '01055443322',
        primaryColor: '#0f766e',
        accentColor: '#d97706',
        branches: 'فرع المهندسين، فرع فيصل',
        plan: 'pro',
        subscriptionStatus: 'active',
        monthlyPriceEgp: 900,
        periodMonths: 2,
        recordInitialPayment: true,
        paymentMethod: 'instapay',
        ownerName: 'أ/ سامي محمود',
        ownerUsername: 'sami',
        ownerPassword: 'password123',
        adminNotes: 'سعر متفق عليه للفرعين',
      },
    });
    assert.equal(createRes.status, 201);
    const createdTenant = createRes.data.tenant;
    assert.equal(createdTenant.slug, 'alamal-center');
    assert.equal(createdTenant.isDemo, false);
    assert.equal(createdTenant.effectivePriceEgp, 900);
    assert.equal(createdTenant.branchesCount, 2);
    assert.equal(createdTenant.totalPaidEgp, 1800);

    const ovLive = await founder.request('/api/superadmin/overview?type=live');
    assert.equal(ovLive.status, 200);
    assert.equal(ovLive.data.tenants.length, 1);
    assert.equal(ovLive.data.kpis.realTenants, 1);
    assert.equal(ovLive.data.kpis.realMrrEgp, 900);
    assert.equal(ovLive.data.kpis.arrEgp, 900 * 12);
    assert.equal(ovLive.data.kpis.totalCollectedEgp, 1800);

    // 5. Update plan, negotiated price & custom module overrides
    const patchRes = await founder.request(`/api/superadmin/tenants/${createdTenant.id}`, {
      method: 'PATCH',
      body: {
        plan: 'basic',
        monthlyPriceEgp: 600,
        moduleOverrides: { billing: true, branches: true },
        adminNotes: 'تم التعديل لباقة أساسية مع فتح الفروع والحسابات',
      },
    });
    assert.equal(patchRes.status, 200);
    assert.equal(patchRes.data.tenant.plan, 'basic');
    assert.equal(patchRes.data.tenant.effectivePriceEgp, 600);
    assert.equal(patchRes.data.tenant.effectiveModules.billing, true);
    assert.equal(patchRes.data.tenant.effectiveModules.branches, true);

    // 6. Suspend tenant -> blocks /api/t/:slug/* with 403 TENANT_SUSPENDED; reactivate restores 200
    const alamalStaff = new TestClient(ctx.baseUrl);
    const alamalLogin = await alamalStaff.loginStaff('alamal-center', 'sami', 'password123');
    assert.equal(alamalLogin.status, 200);

    const stuOk = await alamalStaff.request('/api/t/alamal-center/students');
    assert.equal(stuOk.status, 200);

    const suspendRes = await founder.request(`/api/superadmin/tenants/${createdTenant.id}`, {
      method: 'PATCH',
      body: { subscriptionStatus: 'suspended' },
    });
    assert.equal(suspendRes.status, 200);
    assert.equal(suspendRes.data.tenant.subscriptionStatus, 'suspended');

    const stuBlocked = await alamalStaff.request('/api/t/alamal-center/students');
    assert.equal(stuBlocked.status, 403);
    assert.equal(stuBlocked.data.error.code, 'TENANT_SUSPENDED');

    const bootBlocked = await alamalStaff.request('/api/t/alamal-center/bootstrap');
    assert.equal(bootBlocked.status, 403);
    assert.equal(bootBlocked.data.error.code, 'TENANT_SUSPENDED');

    const portalBlocked = await alamalStaff.request('/api/t/alamal-center/portal/bootstrap');
    assert.equal(portalBlocked.status, 403);
    assert.equal(portalBlocked.data.error.code, 'TENANT_SUSPENDED');

    // Impersonating a suspended tenant must also fail with 403 TENANT_SUSPENDED
    const impSuspended = await founder.request(`/api/superadmin/tenants/${createdTenant.id}/impersonate`, {
      method: 'POST',
    });
    assert.equal(impSuspended.status, 403);
    assert.equal(impSuspended.data.error.code, 'TENANT_SUSPENDED');

    // Reactivate tenant
    const reactivateRes = await founder.request(`/api/superadmin/tenants/${createdTenant.id}`, {
      method: 'PATCH',
      body: { subscriptionStatus: 'active' },
    });
    assert.equal(reactivateRes.status, 200);
    assert.equal(reactivateRes.data.tenant.subscriptionStatus, 'active');

    const stuRestored = await alamalStaff.request('/api/t/alamal-center/students');
    assert.equal(stuRestored.status, 200);

    // 7. Record subscription payment extends expiry & increases totalCollectedEgp
    const expiryBefore = reactivateRes.data.tenant.subscriptionExpiresAt;
    const payRes = await founder.request(`/api/superadmin/tenants/${createdTenant.id}/payments`, {
      method: 'POST',
      body: {
        amountEgp: 1200,
        plan: 'pro',
        paymentMethod: 'vodafone_cash',
        periodMonths: 2,
        notes: 'تجديد شهرين إضافيين',
      },
    });
    assert.equal(payRes.status, 201);
    assert.equal(payRes.data.payment.amountEgp, 1200);
    assert.equal(payRes.data.tenant.plan, 'pro');
    assert.equal(payRes.data.tenant.subscriptionStatus, 'active');
    assert.ok(payRes.data.tenant.subscriptionExpiresAt > expiryBefore);

    const ovAfterPay = await founder.request('/api/superadmin/overview');
    assert.equal(ovAfterPay.data.kpis.totalCollectedEgp, 1800 + 1200);

    // 8. Impersonate active tenant -> sets valid cp_staff_session cookie for /api/t/:slug/bootstrap
    const impClient = new TestClient(ctx.baseUrl);
    // Copy founder cookie to impClient
    impClient.cookies.set('cp_superadmin_session', founder.cookies.get('cp_superadmin_session'));
    const impRes = await impClient.request(`/api/superadmin/tenants/${createdTenant.id}/impersonate`, {
      method: 'POST',
    });
    assert.equal(impRes.status, 200);
    assert.equal(impRes.data.slug, 'alamal-center');
    assert.equal(impRes.data.redirectUrl, '/c/alamal-center');
    assert.ok(impClient.cookies.has('cp_staff_session'));

    const impBoot = await impClient.request('/api/t/alamal-center/bootstrap');
    assert.equal(impBoot.status, 200);
    assert.equal(impBoot.data.authenticated, true);
    assert.equal(impBoot.data.user.username, 'sami');

    // 9. CSV Export has UTF-8 BOM and formula neutralization
    const csvRes = await founder.request('/api/superadmin/export/csv');
    assert.equal(csvRes.status, 200);
    assert.equal(csvRes.rawBytes[0], 0xef);
    assert.equal(csvRes.rawBytes[1], 0xbb);
    assert.equal(csvRes.rawBytes[2], 0xbf);
    assert.ok(csvRes.data.includes("'=HYPERLINK("));

    // 10. platform_audit_logs immutability triggers
    assert.throws(() => {
      ctx.db.prepare("UPDATE platform_audit_logs SET action = 'TAMPERED' WHERE id = 1").run();
    }, /PLATFORM_AUDIT_IMMUTABLE/);

    assert.throws(() => {
      ctx.db.prepare('DELETE FROM platform_audit_logs WHERE id = 1').run();
    }, /PLATFORM_AUDIT_IMMUTABLE/);

    // 11. Delete tenant cascades & logs TENANT_DELETED
    const delRes = await founder.request(`/api/superadmin/tenants/${createdTenant.id}`, {
      method: 'DELETE',
    });
    assert.equal(delRes.status, 200);
    assert.equal(delRes.data.deleted, true);

    const checkDeleted = ctx.db.prepare('SELECT id FROM tenants WHERE id = ?').get(createdTenant.id);
    assert.equal(checkDeleted, undefined);

    const ovAfterDel = await founder.request('/api/superadmin/overview');
    assert.ok(ovAfterDel.data.auditLogs.some((l) => l.action === 'TENANT_DELETED' && l.targetSlug === 'alamal-center'));

    // 12. Change founder password & verify
    const passRes = await founder.request('/api/superadmin/password', {
      method: 'POST',
      body: { currentPassword: 'admin123', newPassword: 'newfounder99' },
    });
    assert.equal(passRes.status, 200);

    const loginOldPass = await new TestClient(ctx.baseUrl).request('/api/superadmin/login', {
      method: 'POST',
      body: { username: 'elalfy', password: 'admin123' },
    });
    assert.equal(loginOldPass.status, 401);

    const loginNewPass = await new TestClient(ctx.baseUrl).request('/api/superadmin/login', {
      method: 'POST',
      body: { username: 'elalfy', password: 'newfounder99' },
    });
    assert.equal(loginNewPass.status, 200);
  } finally {
    await ctx.cleanup();
  }
});

test('Legacy database migration upgrades tenants table without data loss and seeds founder + backfills expiries', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'centerpro-mig-'));
  const dbPath = path.join(tmpDir, 'legacy.db');

  try {
    // Simulate a legacy DB before Founder Command Center columns existed
    const legacy = new DatabaseSync(dbPath);
    legacy.exec(`
      CREATE TABLE tenants (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        slug TEXT NOT NULL UNIQUE,
        brand_name TEXT NOT NULL,
        subject TEXT NOT NULL DEFAULT '',
        whatsapp TEXT NOT NULL DEFAULT '',
        primary_color TEXT NOT NULL DEFAULT '#0f766e',
        accent_color TEXT NOT NULL DEFAULT '#d97706',
        plan TEXT NOT NULL DEFAULT 'pro',
        module_overrides TEXT NOT NULL DEFAULT '{}',
        is_demo INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      INSERT INTO tenants (slug, brand_name, plan, is_demo) VALUES ('legacy-center', 'سنتر قديم', 'pro', 0);
    `);
    legacy.close();

    // Open through openDatabase + seedDatabase
    const db = openDatabase(dbPath);
    seedDatabase(db);

    const cols = db.prepare('PRAGMA table_info(tenants)').all().map((c) => c.name);
    assert.ok(cols.includes('subscription_status'));
    assert.ok(cols.includes('monthly_price_egp'));
    assert.ok(cols.includes('subscription_expires_at'));
    assert.ok(cols.includes('admin_notes'));

    const legacyTenant = db.prepare("SELECT * FROM tenants WHERE slug = 'legacy-center'").get();
    assert.equal(legacyTenant.brand_name, 'سنتر قديم');
    assert.equal(legacyTenant.subscription_status, 'active');
    assert.ok(legacyTenant.subscription_expires_at);

    const founderRow = db.prepare("SELECT * FROM platform_admins WHERE username = 'elalfy'").get();
    assert.ok(founderRow);

    const payCount = db.prepare('SELECT COUNT(*) AS cnt FROM subscription_payments').get().cnt;
    assert.equal(payCount, 0);

    db.close();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Founder Privacy Hardening: zero public founder links/hints, /admin.html blocked, and secret ADMIN_ROUTE enforced', async () => {
  const indexHtml = fs.readFileSync(path.resolve('public', 'index.html'), 'utf8');
  const adminHtml = fs.readFileSync(path.resolve('public', 'admin.html'), 'utf8');
  const adminJs = fs.readFileSync(path.resolve('public', 'js', 'admin.js'), 'utf8');

  assert.ok(!indexHtml.includes('/admin'), 'index.html must not expose /admin link');
  assert.ok(!indexHtml.includes('nav-superadmin-link'), 'index.html must not expose nav-superadmin-link');
  assert.ok(!adminHtml.includes('sa-demo-hint'), 'admin.html must not contain credential hint');
  assert.ok(!adminHtml.includes('admin123') && !adminHtml.includes('elalfy'), 'admin.html must not leak founder credentials');
  assert.ok(!adminJs.includes('admin123') && !adminJs.includes('elalfy'), 'admin.js must not leak founder credentials');

  const ctx = await startTestApp();
  try {
    const client = new TestClient(ctx.baseUrl);

    // Direct /admin.html is always 404
    const directHtml = await client.request('/admin.html');
    assert.equal(directHtml.status, 404);

    // When custom secret ADMIN_ROUTE is configured, /admin returns 404 and secret route returns 200
    configureRuntime({ adminRoute: '/hq-secret-99' });
    const oldRoute = await client.request('/admin');
    assert.equal(oldRoute.status, 404);

    const secretRoute = await client.request('/hq-secret-99');
    assert.equal(secretRoute.status, 200);
    assert.ok(secretRoute.data.includes('sa-login-screen'));
  } finally {
    configureRuntime({ adminRoute: '/admin' });
    await ctx.cleanup();
  }
});
