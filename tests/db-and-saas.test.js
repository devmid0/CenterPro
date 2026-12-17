import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp, TestClient } from './helper.js';

test('Self-serve SaaS onboarding creates isolated tenant and enforces plan & custom module overrides', async () => {
  const ctx = await startTestApp();
  try {
    const client = new TestClient(ctx.baseUrl);

    // 1. Check demos endpoint
    const demosRes = await client.request('/api/saas/demos');
    assert.equal(demosRes.status, 200);
    assert.equal(demosRes.data.demos.length, 3);

    // 2. Register a brand new tenant
    const regRes = await client.request('/api/saas/register', {
      method: 'POST',
      body: {
        brandName: 'سنتر النخبة الجديد',
        slug: 'el-nokhba-new',
        subject: 'فيزياء',
        whatsapp: '01099887766',
        primaryColor: '#0369a1',
        accentColor: '#f59e0b',
        branches: 'فرع الدقي، فرع المعادي',
        plan: 'pro',
        ownerName: 'أ/ طارق عبد الرحمن',
        ownerUsername: 'tarek',
        ownerPassword: 'secret123',
      },
    });
    assert.equal(regRes.status, 201);
    assert.equal(regRes.data.tenant.slug, 'el-nokhba-new');
    assert.equal(regRes.data.redirectUrl, '/c/el-nokhba-new');

    // Verify new tenant has isolated bootstrap + 2 branches
    const bootRes = await client.request('/api/t/el-nokhba-new/bootstrap');
    assert.equal(bootRes.status, 200);
    assert.equal(bootRes.data.authenticated, true);
    assert.equal(bootRes.data.branches.length, 2);

    // 3. Cross-tenant isolation: token for el-nokhba-new MUST NOT work on altafawok
    const crossBoot = await client.request('/api/t/altafawok/bootstrap');
    assert.equal(crossBoot.status, 200);
    assert.equal(crossBoot.data.authenticated, false);

    const crossStu = await client.request('/api/t/altafawok/students');
    assert.equal(crossStu.status, 401);

    // 4. Test mr-ahmed (basic plan) gets 403 MODULE_LOCKED on billing, rooms, insights
    const ahmedClient = new TestClient(ctx.baseUrl);
    const ahmedLogin = await ahmedClient.loginStaff('mr-ahmed', 'ahmed', '123456');
    assert.equal(ahmedLogin.status, 200);

    for (const lockedEndpoint of ['/billing/overview', '/rooms/overview', '/insights']) {
      const r = await ahmedClient.request(`/api/t/mr-ahmed${lockedEndpoint}`);
      assert.equal(r.status, 403);
      assert.equal(r.data.error.code, 'MODULE_LOCKED');
    }

    // 5. Owner enables custom override for billing on mr-ahmed and succeeds
    const pkgRes = await ahmedClient.request('/api/t/mr-ahmed/package', {
      method: 'PUT',
      body: {
        plan: 'basic',
        moduleOverrides: { billing: true },
      },
    });
    assert.equal(pkgRes.status, 200);
    assert.equal(pkgRes.data.effectiveModules.billing, true);

    const billingNow = await ahmedClient.request('/api/t/mr-ahmed/billing/overview');
    assert.equal(billingNow.status, 200);
    assert.ok(Array.isArray(billingNow.data.payments));

    // Cross-tenant ID tampering check: altafawok student ID cannot be edited from mr-ahmed
    const altaStu = ctx.db.prepare(`
      SELECT s.id FROM students s JOIN tenants t ON t.id = s.tenant_id WHERE t.slug = 'altafawok' LIMIT 1
    `).get();
    const tamperRes = await ahmedClient.request(`/api/t/mr-ahmed/students/${altaStu.id}`, {
      method: 'PUT',
      body: { fullName: 'Hacked' },
    });
    assert.equal(tamperRes.status, 404);

    // 6. Regression: Registering a tenant with apostrophe in brandName preserves apostrophe safely via bound SQL param
    const apostropheClient = new TestClient(ctx.baseUrl);
    const apoReg = await apostropheClient.request('/api/saas/register', {
      method: 'POST',
      body: {
        brandName: "O'Brien Center",
        slug: 'obrien-center',
        subject: 'English',
        whatsapp: '01011223344',
        plan: 'pro',
        ownerName: "Mr. O'Brien",
        ownerUsername: 'obrien',
        ownerPassword: 'secret123',
      },
    });
    assert.equal(apoReg.status, 201);
    assert.equal(apoReg.data.tenant.brandName, "O'Brien Center");

    const crmRes = await apostropheClient.request('/api/t/obrien-center/crm/overview');
    assert.equal(crmRes.status, 200);
    assert.ok(crmRes.data.templates.some((t) => t.body.includes("O'Brien Center")));
  } finally {
    await ctx.cleanup();
  }
});
