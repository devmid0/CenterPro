import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDatabase } from '../src/db/database.js';
import { seedDatabase, seedPlatformDefaults, seedSingleTenant } from '../src/db/seed.js';
import { handleApiRequest } from '../src/routes/api-router.js';
import { sendError, sendJson } from '../src/routes/http.js';
import { handleInternalRequest, signInternalHeaders } from '../src/cloudflare/internal-rpc.js';
import { DEMO_SLUGS, hydrateTenantShardFromPrimary } from '../src/cloudflare/shard-hydration.js';
import { verifyToken } from '../src/security/crypto.js';
import { HttpError } from '../src/security/rbac.js';
import { runtimeState } from '../src/runtime.js';

function createMockRes() {
  let status = 200;
  let headers = {};
  let body = '';
  return {
    writeHead(s, h = {}) {
      status = s;
      headers = { ...headers, ...h };
    },
    end(chunk = '') {
      body = String(chunk || '');
    },
    result() {
      let data = body;
      try {
        data = JSON.parse(body);
      } catch {}
      return { status, headers, data };
    },
  };
}

test('Stage 2: Legacy students migration rebuilds CHECK + backfills barcodes & counters, and single-tenant sharding works with HMAC', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'centerpro-stage2-mig-'));
  let primaryDb = null;
  const shardDbs = new Map();
  try {
    // 1. Legacy students table missing 'exempt' CHECK and Stage 2 columns
    const legacyPath = path.join(tmpDir, 'legacy-students.db');
    const legacy = new DatabaseSync(legacyPath);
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
      CREATE TABLE branches (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        address TEXT NOT NULL DEFAULT '',
        phone TEXT NOT NULL DEFAULT '',
        is_active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE TABLE groups (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
        room_id INTEGER,
        instructor_id INTEGER,
        name TEXT NOT NULL,
        grade TEXT NOT NULL,
        max_capacity INTEGER NOT NULL DEFAULT 50,
        monthly_fee REAL NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE TABLE students (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
        group_id INTEGER REFERENCES groups(id) ON DELETE SET NULL,
        student_code TEXT NOT NULL,
        full_name TEXT NOT NULL,
        grade TEXT NOT NULL,
        track TEXT NOT NULL DEFAULT 'عام',
        school TEXT NOT NULL DEFAULT '',
        phone TEXT NOT NULL,
        father_phone TEXT NOT NULL,
        mother_phone TEXT NOT NULL DEFAULT '',
        address TEXT NOT NULL DEFAULT '',
        notes TEXT NOT NULL DEFAULT '',
        portal_pin TEXT NOT NULL DEFAULT '1234',
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'dropped')),
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE(tenant_id, student_code)
      );
      INSERT INTO tenants (id, slug, brand_name) VALUES (1, 'legacy-stu', 'سنتر قديم');
      INSERT INTO branches (id, tenant_id, name) VALUES (1, 1, 'الفرع الرئيسي');
      INSERT INTO students (tenant_id, branch_id, student_code, full_name, grade, phone, father_phone)
        VALUES (1, 1, 'OLD-1005', 'طالب قديم 1', '3 ثانوي', '01011111111', '01022222222');
    `);
    legacy.close();

    const upgraded = openDatabase(legacyPath);
    const stuCols = upgraded.prepare('PRAGMA table_info(students)').all().map((c) => c.name);
    assert.ok(stuCols.includes('permanent_barcode'));
    assert.ok(stuCols.includes('card_status'));
    assert.ok(stuCols.includes('token_version'));

    // Backfilled barcode & counters
    const stuRow = upgraded.prepare("SELECT * FROM students WHERE student_code = 'OLD-1005'").get();
    assert.equal(stuRow.permanent_barcode, 'CP-000001');

    // 'exempt' status now allowed after rebuild
    upgraded.prepare(`
      INSERT INTO students (tenant_id, branch_id, student_code, permanent_barcode, full_name, grade, phone, father_phone, status)
      VALUES (1, 1, 'OLD-1006', 'CP-000002', 'طالب منحة', '3 ثانوي', '01033333333', '01044444444', 'exempt')
    `).run();

    const bcCounter = upgraded.prepare("SELECT last_seq FROM tenant_counters WHERE tenant_id = 1 AND counter_key = 'permanent_barcode'").get();
    assert.equal(Number(bcCounter.last_seq), 1);
    upgraded.close();

    // 2. Single-tenant seeding + sharded DO internal RPC + HMAC simulation
    primaryDb = openDatabase(path.join(tmpDir, 'primary.db'));
    seedPlatformDefaults(primaryDb);

    const getShardDb = (slug) => {
      if (!shardDbs.has(slug)) {
        const sdb = openDatabase(path.join(tmpDir, `tenant-${slug}.db`));
        if (['mr-ahmed', 'dr-sara', 'altafawok'].includes(slug)) {
          seedSingleTenant(sdb, slug);
        }
        shardDbs.set(slug, sdb);
      }
      return shardDbs.get(slug);
    };

    const altaDb = getShardDb('altafawok');
    assert.equal(altaDb.prepare('SELECT COUNT(*) AS c FROM tenants').get().c, 1);
    assert.equal(altaDb.prepare("SELECT COUNT(*) AS c FROM students WHERE status = 'exempt'").get().c, 1);
    assert.equal(altaDb.prepare("SELECT COUNT(*) AS c FROM students WHERE card_status = 'queued'").get().c, 1);

    // Wire internalRpc across primaryDb <-> shardDbs using real HMAC verification
    const dispatchInternal = async (targetDb, method, pathname, body) => {
      const rawBody = body !== null && body !== undefined ? JSON.stringify(body) : '';
      const hdrs = signInternalHeaders(method, pathname, rawBody, runtimeState.secret);
      const plainHdrs = {};
      for (const [k, v] of Object.entries(hdrs)) plainHdrs[k.toLowerCase()] = v;
      const req = { method, url: pathname, headers: plainHdrs, _rawBody: rawBody };
      const res = createMockRes();
      try {
        await handleInternalRequest({ req, res, db: targetDb, pathname, secret: runtimeState.secret });
      } catch (err) {
        sendError(res, err);
      }
      return res.result();
    };

    const internalRpc = {
      async provisionTenant(slug, payload) {
        const r = await dispatchInternal(getShardDb(slug), 'POST', '/_internal/tenant/provision', payload);
        return r.data;
      },
      async syncTenant(slug, patch) {
        const r = await dispatchInternal(getShardDb(slug), 'PATCH', '/_internal/tenant/sync', { slug, ...patch });
        return r.data;
      },
      async getTenantStats(slug) {
        const r = await dispatchInternal(getShardDb(slug), 'GET', '/_internal/tenant/stats', null);
        return r.data;
      },
      async impersonateTenant(slug, adminUsername) {
        const r = await dispatchInternal(getShardDb(slug), 'POST', '/_internal/tenant/impersonate', { slug, adminUsername });
        return r.data;
      },
      async deleteTenant(slug) {
        const r = await dispatchInternal(getShardDb(slug), 'DELETE', '/_internal/tenant/delete', { slug });
        return r.data;
      },
    };

    // Invalid HMAC signature must fail with 403 INTERNAL_AUTH_FAILED
    const badRes = createMockRes();
    try {
      await handleInternalRequest({
        req: { method: 'GET', url: '/_internal/tenant/stats', headers: { 'x-internal-ts': '1', 'x-internal-sig': 'bad' }, _rawBody: '' },
        res: badRes,
        db: altaDb,
        pathname: '/_internal/tenant/stats',
        secret: runtimeState.secret,
      });
    } catch (err) {
      sendError(badRes, err);
    }
    assert.equal(badRes.result().status, 403);
    assert.equal(badRes.result().data.error.code, 'INTERNAL_AUTH_FAILED');

    // Register a brand new tenant on primaryDb -> provisions into tenant:sharded-center DO
    const regReq = {
      method: 'POST',
      url: '/api/saas/register',
      headers: {},
      _rawBody: JSON.stringify({
        brandName: 'سنتر الشارد الجديد',
        slug: 'sharded-center',
        plan: 'pro',
        ownerName: 'أ/ علاء',
        ownerUsername: 'alaa',
        ownerPassword: 'password123',
      }),
    };
    const regResObj = createMockRes();
    await handleApiRequest({ req: regReq, res: regResObj, db: primaryDb, pathname: '/api/saas/register', internalRpc });
    const regOut = regResObj.result();
    assert.equal(regOut.status, 201);

    // Extract cookie and verify bootstrap works directly against the isolated shard DB!
    const rawCookie = String(regOut.headers['Set-Cookie'] || '').split(';')[0];
    const bootResObj = createMockRes();
    await handleApiRequest({
      req: { method: 'GET', url: '/api/t/sharded-center/bootstrap', headers: { cookie: rawCookie }, _rawBody: '' },
      res: bootResObj,
      db: getShardDb('sharded-center'),
      pathname: '/api/t/sharded-center/bootstrap',
    });
    assert.equal(bootResObj.result().status, 200);
    assert.equal(bootResObj.result().data.authenticated, true);
    assert.equal(bootResObj.result().data.user.username, 'alaa');

    // 3. Verify Service Worker & app.html script includes & dist/worker.js purity
    const sw = fs.readFileSync(path.resolve('public/sw.js'), 'utf8');
    assert.ok(sw.includes('centerpro-shell-v10'));
    assert.ok(sw.includes('/js/indexeddb.js'));
    assert.ok(sw.includes('/js/vendor/barcode-decoder.min.js'));
    assert.ok(sw.includes('/js/barcode-decoder.js'));
    assert.ok(sw.includes('/js/card-export.js'));
    assert.ok(sw.includes('/js/modules/cards.js'));

    const appHtml = fs.readFileSync(path.resolve('public/app.html'), 'utf8');
    assert.ok(appHtml.includes('/js/indexeddb.js'));
    assert.ok(appHtml.includes('/js/barcode-decoder.js'));
    assert.ok(appHtml.includes('/js/card-export.js'));
    assert.ok(appHtml.includes('/js/modules/cards.js'));

    const workerBundle = fs.readFileSync(path.resolve('dist/worker.js'), 'utf8');
    assert.ok(!workerBundle.includes('node:sqlite'), 'dist/worker.js must not import node:sqlite');
  } finally {
    try { primaryDb.close(); } catch {}
    for (const sdb of shardDbs.values()) {
      try { sdb.close(); } catch {}
    }
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch {}
  }
});

test('Stage 2 Sharding Defects Fixed: atomic rollback, canonical IDs, live CSV stats, strict shard delete & cold-start hydration', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'centerpro-stage2-sharding-fixes-'));
  try {
    const primaryDb = openDatabase(path.join(tmpDir, 'primary.db'));
    seedDatabase(primaryDb);

    // 1. Canonical demo IDs on primary (1, 2, 3) & single-tenant shard (1, 2, 3)
    const demoPrimaryIds = primaryDb.prepare('SELECT id, slug FROM tenants ORDER BY id ASC').all();
    assert.deepEqual(
      demoPrimaryIds.map((r) => ({ id: Number(r.id), slug: r.slug })),
      [
        { id: 1, slug: 'mr-ahmed' },
        { id: 2, slug: 'dr-sara' },
        { id: 3, slug: 'altafawok' },
      ]
    );

    const shardDbs = new Map();
    const getShardDb = (slug) => {
      if (!shardDbs.has(slug)) {
        shardDbs.set(slug, openDatabase(path.join(tmpDir, `tenant-${slug}.db`)));
      }
      return shardDbs.get(slug);
    };

    const dispatchInternal = async (targetDb, method, pathWithQuery, body) => {
      const parsedUrl = new URL(pathWithQuery, 'https://internal.centerpro.local');
      const rawBody = body !== null && body !== undefined ? JSON.stringify(body) : '';
      const hdrs = signInternalHeaders(method, parsedUrl.pathname, rawBody, runtimeState.secret);
      const plainHdrs = {};
      for (const [k, v] of Object.entries(hdrs)) plainHdrs[k.toLowerCase()] = v;
      const req = { method, url: parsedUrl.pathname + parsedUrl.search, headers: plainHdrs, _rawBody: rawBody };
      const res = createMockRes();
      try {
        await handleInternalRequest({ req, res, db: targetDb, pathname: parsedUrl.pathname, secret: runtimeState.secret });
      } catch (err) {
        sendError(res, err);
      }
      const result = res.result();
      if (result.status >= 400) {
        const errObj = result.data?.error || {};
        throw new HttpError(result.status, errObj.code || 'INTERNAL_RPC_ERROR', errObj.message || 'Internal RPC failed');
      }
      return result.data;
    };

    let failProvisionOnce = false;
    let failDeleteOnce = false;

    const internalRpc = {
      async provisionTenant(slug, payload) {
        if (failProvisionOnce) {
          failProvisionOnce = false;
          throw new HttpError(502, 'SHARD_UNAVAILABLE', 'Simulated shard outage');
        }
        return dispatchInternal(getShardDb(slug), 'POST', '/_internal/tenant/provision', payload);
      },
      async syncTenant(slug, patch) {
        return dispatchInternal(getShardDb(slug), 'PATCH', '/_internal/tenant/sync', { slug, ...patch });
      },
      async getTenantStats(slug) {
        return dispatchInternal(getShardDb(slug), 'GET', '/_internal/tenant/stats', null);
      },
      async impersonateTenant(slug, adminUsername) {
        return dispatchInternal(getShardDb(slug), 'POST', '/_internal/tenant/impersonate', { slug, adminUsername });
      },
      async deleteTenant(slug) {
        if (failDeleteOnce) {
          failDeleteOnce = false;
          throw new HttpError(502, 'SHARD_DELETE_ERROR', 'Simulated delete failure');
        }
        return dispatchInternal(getShardDb(slug), 'DELETE', '/_internal/tenant/delete', { slug });
      },
      async getPrimaryTenantMeta(slug) {
        return dispatchInternal(
          primaryDb,
          'GET',
          `/_internal/primary/tenant-meta?slug=${encodeURIComponent(slug)}`,
          null
        );
      },
    };

    // 2. Compensation rollback on /api/saas/register failure -> no 409 SLUG_TAKEN orphan left in primary
    failProvisionOnce = true;
    const saasFailRes = createMockRes();
    let saasErr = null;
    try {
      await handleApiRequest({
        req: {
          method: 'POST',
          url: '/api/saas/register',
          headers: {},
          _rawBody: JSON.stringify({
            brandName: 'سنتر تعويض',
            slug: 'retry-saas',
            plan: 'pro',
            ownerName: 'أ/ عمر',
            ownerUsername: 'omar',
            ownerPassword: 'password123',
          }),
        },
        res: saasFailRes,
        db: primaryDb,
        pathname: '/api/saas/register',
        internalRpc,
      });
    } catch (e) {
      saasErr = e;
    }
    assert.equal(saasErr?.code, 'SHARD_UNAVAILABLE');
    assert.equal(primaryDb.prepare("SELECT id FROM tenants WHERE slug = 'retry-saas'").get(), undefined);

    // Retry exact same slug succeeds cleanly with 201 and canonical tenant.id parity
    const saasOkRes = createMockRes();
    await handleApiRequest({
      req: {
        method: 'POST',
        url: '/api/saas/register',
        headers: {},
        _rawBody: JSON.stringify({
          brandName: 'سنتر تعويض',
          slug: 'retry-saas',
          plan: 'pro',
          ownerName: 'أ/ عمر',
          ownerUsername: 'omar',
          ownerPassword: 'password123',
        }),
      },
      res: saasOkRes,
      db: primaryDb,
      pathname: '/api/saas/register',
      internalRpc,
    });
    const saasOut = saasOkRes.result();
    assert.equal(saasOut.status, 201);
    const primaryRetryRow = primaryDb.prepare("SELECT id FROM tenants WHERE slug = 'retry-saas'").get();
    const shardRetryRow = getShardDb('retry-saas').prepare("SELECT id FROM tenants WHERE slug = 'retry-saas'").get();
    assert.ok(primaryRetryRow && shardRetryRow);
    assert.equal(Number(primaryRetryRow.id), Number(shardRetryRow.id));
    assert.equal(Number(saasOut.data.tenant.id), Number(primaryRetryRow.id));
    assert.equal(Number(saasOut.data.user.tenant_id), Number(primaryRetryRow.id));

    const staffCookieVal = String(saasOut.headers['Set-Cookie'] || '').split(';')[0].replace('cp_staff_session=', '');
    const verifiedStaff = verifyToken(staffCookieVal);
    assert.equal(Number(verifiedStaff.tenantId), Number(primaryRetryRow.id));
    assert.equal(Number(verifiedStaff.userId), Number(saasOut.data.user.id));

    // 3. SuperAdmin login + compensation rollback on POST /api/superadmin/tenants
    const saLoginRes = createMockRes();
    await handleApiRequest({
      req: {
        method: 'POST',
        url: '/api/superadmin/login',
        headers: {},
        _rawBody: JSON.stringify({ username: 'elalfy', password: 'admin123' }),
      },
      res: saLoginRes,
      db: primaryDb,
      pathname: '/api/superadmin/login',
    });
    assert.equal(saLoginRes.result().status, 200);
    const saCookie = String(saLoginRes.result().headers['Set-Cookie'] || '').split(';')[0];

    failProvisionOnce = true;
    let saCreateErr = null;
    try {
      await handleApiRequest({
        req: {
          method: 'POST',
          url: '/api/superadmin/tenants',
          headers: { cookie: saCookie },
          _rawBody: JSON.stringify({
            brandName: 'سنتر المشرف',
            slug: 'retry-admin',
            plan: 'enterprise',
            recordInitialPayment: true,
            ownerName: 'أ/ طارق',
            ownerUsername: 'tarek',
            ownerPassword: 'password123',
          }),
        },
        res: createMockRes(),
        db: primaryDb,
        pathname: '/api/superadmin/tenants',
        internalRpc,
      });
    } catch (e) {
      saCreateErr = e;
    }
    assert.equal(saCreateErr?.code, 'SHARD_UNAVAILABLE');
    assert.equal(primaryDb.prepare("SELECT id FROM tenants WHERE slug = 'retry-admin'").get(), undefined);

    // Retry POST /api/superadmin/tenants succeeds with 1:1 canonical tenant.id
    const saCreateOk = createMockRes();
    await handleApiRequest({
      req: {
        method: 'POST',
        url: '/api/superadmin/tenants',
        headers: { cookie: saCookie },
        _rawBody: JSON.stringify({
          brandName: 'سنتر المشرف',
          slug: 'retry-admin',
          plan: 'enterprise',
          recordInitialPayment: true,
          ownerName: 'أ/ طارق',
          ownerUsername: 'tarek',
          ownerPassword: 'password123',
        }),
      },
      res: saCreateOk,
      db: primaryDb,
      pathname: '/api/superadmin/tenants',
      internalRpc,
    });
    assert.equal(saCreateOk.result().status, 201);
    const adminCreatedId = Number(saCreateOk.result().data.tenant.id);
    const shardAdminRow = getShardDb('retry-admin').prepare("SELECT id FROM tenants WHERE slug = 'retry-admin'").get();
    assert.equal(Number(shardAdminRow.id), adminCreatedId);

    // Insert a student into the isolated shard ONLY (primary has 0 students for retry-admin)
    const retryAdminShard = getShardDb('retry-admin');
    const retryAdminBranch = retryAdminShard.prepare('SELECT id FROM branches WHERE tenant_id = ? LIMIT 1').get(adminCreatedId);
    retryAdminShard.prepare(`
      INSERT INTO students (tenant_id, branch_id, student_code, permanent_barcode, full_name, grade, phone, father_phone)
      VALUES (?, ?, 'RA-1001', 'CP-000001', 'طالب شارد', '3 ثانوي', '01099887766', '01099887765')
    `).run(adminCreatedId, retryAdminBranch.id);

    // 4. GET /api/superadmin/export/csv must call shard getTenantStats and export live student count (1, not 0)
    const csvRes = createMockRes();
    await handleApiRequest({
      req: {
        method: 'GET',
        url: '/api/superadmin/export/csv',
        headers: { cookie: saCookie },
        _rawBody: '',
      },
      res: csvRes,
      db: primaryDb,
      pathname: '/api/superadmin/export/csv',
      internalRpc,
    });
    const csvResult = csvRes.result();
    assert.equal(csvResult.status, 200);
    const retryAdminCsvLine = String(csvResult.data)
      .split(/\r?\n/)
      .find((line) => line.includes(',retry-admin,'));
    assert.ok(retryAdminCsvLine, 'CSV must contain retry-admin row');
    assert.ok(retryAdminCsvLine.includes(',live,1,1,1,'), `Expected live shard stats in CSV row, got: ${retryAdminCsvLine}`);

    // 5. DELETE /api/superadmin/tenants/:id propagates shard delete error (502 SHARD_DELETE_FAILED) before touching primary
    failDeleteOnce = true;
    let delErr = null;
    try {
      await handleApiRequest({
        req: {
          method: 'DELETE',
          url: `/api/superadmin/tenants/${adminCreatedId}`,
          headers: { cookie: saCookie },
          _rawBody: '',
        },
        res: createMockRes(),
        db: primaryDb,
        pathname: `/api/superadmin/tenants/${adminCreatedId}`,
        internalRpc,
      });
    } catch (e) {
      delErr = e;
    }
    assert.equal(delErr?.status, 502);
    assert.equal(delErr?.code, 'SHARD_DELETE_FAILED');
    assert.ok(primaryDb.prepare('SELECT id FROM tenants WHERE id = ?').get(adminCreatedId), 'Primary row must remain when shard wipe fails');

    // Now delete succeeds on both shard and primary
    const delOkRes = createMockRes();
    await handleApiRequest({
      req: {
        method: 'DELETE',
        url: `/api/superadmin/tenants/${adminCreatedId}`,
        headers: { cookie: saCookie },
        _rawBody: '',
      },
      res: delOkRes,
      db: primaryDb,
      pathname: `/api/superadmin/tenants/${adminCreatedId}`,
      internalRpc,
    });
    assert.equal(delOkRes.result().status, 200);
    assert.equal(primaryDb.prepare('SELECT id FROM tenants WHERE id = ?').get(adminCreatedId), undefined);
    assert.equal(retryAdminShard.prepare('SELECT id FROM tenants WHERE id = ?').get(adminCreatedId), undefined);

    // 6. Cold-start hydration & deleted-demo non-resurrection
    // (a) Unknown slug -> primary returns 404 -> shard remains empty and returns 404 cleanly
    const unknownShard = getShardDb('does-not-exist');
    const unknownHydrate = await hydrateTenantShardFromPrimary({
      db: unknownShard,
      slug: 'does-not-exist',
      internalRpc,
      demoSlugs: DEMO_SLUGS,
    });
    assert.equal(unknownHydrate.hydrated, false);
    assert.equal(unknownHydrate.reason, 'NOT_FOUND_IN_PRIMARY');
    assert.equal(unknownShard.prepare('SELECT COUNT(*) AS c FROM tenants').get().c, 0);

    // (b) Delete demo tenant 'altafawok' (id=3) on primary -> cold-start shard must NOT resurrect it!
    const delDemoRes = createMockRes();
    await handleApiRequest({
      req: {
        method: 'DELETE',
        url: '/api/superadmin/tenants/3',
        headers: { cookie: saCookie },
        _rawBody: '',
      },
      res: delDemoRes,
      db: primaryDb,
      pathname: '/api/superadmin/tenants/3',
      internalRpc,
    });
    assert.equal(delDemoRes.result().status, 200);

    const coldDeletedDemoShard = openDatabase(path.join(tmpDir, 'cold-altafawok.db'));
    const deletedDemoHydrate = await hydrateTenantShardFromPrimary({
      db: coldDeletedDemoShard,
      slug: 'altafawok',
      internalRpc,
      demoSlugs: DEMO_SLUGS,
    });
    assert.equal(deletedDemoHydrate.hydrated, false);
    assert.equal(deletedDemoHydrate.reason, 'NOT_FOUND_IN_PRIMARY');
    assert.equal(coldDeletedDemoShard.prepare('SELECT COUNT(*) AS c FROM tenants').get().c, 0);
    coldDeletedDemoShard.close();

    // (c) Existing demo tenant 'dr-sara' (id=2) hydrates with canonical id=2
    const coldSaraShard = openDatabase(path.join(tmpDir, 'cold-sara.db'));
    const saraHydrate = await hydrateTenantShardFromPrimary({
      db: coldSaraShard,
      slug: 'dr-sara',
      internalRpc,
      demoSlugs: DEMO_SLUGS,
    });
    assert.equal(saraHydrate.hydrated, true);
    assert.equal(saraHydrate.mode, 'demo-seed');
    assert.equal(Number(coldSaraShard.prepare("SELECT id FROM tenants WHERE slug = 'dr-sara'").get().id), 2);
    coldSaraShard.close();

    // (d) Pre-existing non-demo tenant stored in primary (never written to cold shard yet) hydrates full snapshot & canonical id
    const preExistingId = Number(
      primaryDb.prepare(`
        INSERT INTO tenants (slug, brand_name, subject, plan, is_demo, subscription_status)
        VALUES ('legacy-primary-only', 'سنتر قديم بالرئيسية', 'كيمياء', 'enterprise', 0, 'active')
      `).run().lastInsertRowid
    );
    const legacyBrId = Number(
      primaryDb.prepare("INSERT INTO branches (tenant_id, name) VALUES (?, 'فرع الجيزة')").run(preExistingId).lastInsertRowid
    );
    primaryDb.prepare(`
      INSERT INTO users (tenant_id, branch_id, full_name, username, password_hash, role)
      VALUES (?, ?, 'أ/ محمد', 'mohamed', 'hash123', 'owner')
    `).run(preExistingId, legacyBrId);
    primaryDb.prepare(`
      INSERT INTO students (tenant_id, branch_id, student_code, permanent_barcode, full_name, grade, phone, father_phone)
      VALUES (?, ?, 'LEG-1001', 'CP-000001', 'طالب قديم مهاجر', '3 ثانوي', '01011122233', '01011122234')
    `).run(preExistingId, legacyBrId);

    const coldLegacyShard = openDatabase(path.join(tmpDir, 'cold-legacy-primary-only.db'));
    const legacyHydrate = await hydrateTenantShardFromPrimary({
      db: coldLegacyShard,
      slug: 'legacy-primary-only',
      internalRpc,
      demoSlugs: DEMO_SLUGS,
    });
    assert.equal(legacyHydrate.hydrated, true);
    assert.equal(legacyHydrate.mode, 'primary-snapshot');
    assert.equal(Number(legacyHydrate.tenantId), preExistingId);

    const hydratedTenant = coldLegacyShard.prepare("SELECT * FROM tenants WHERE slug = 'legacy-primary-only'").get();
    assert.equal(Number(hydratedTenant.id), preExistingId);
    assert.equal(coldLegacyShard.prepare('SELECT COUNT(*) AS c FROM branches WHERE tenant_id = ?').get(preExistingId).c, 1);
    assert.equal(coldLegacyShard.prepare('SELECT COUNT(*) AS c FROM users WHERE tenant_id = ?').get(preExistingId).c, 1);
    assert.equal(coldLegacyShard.prepare('SELECT COUNT(*) AS c FROM students WHERE tenant_id = ?').get(preExistingId).c, 1);
    coldLegacyShard.close();

    primaryDb.close();
    for (const sdb of shardDbs.values()) sdb.close();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
