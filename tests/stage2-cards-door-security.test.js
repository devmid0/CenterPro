import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { startTestApp, TestClient } from './helper.js';

test('Stage 2: Permanent barcodes, exempt status, cards queue & A4 batch print, door attendance, quick-collect, billing pagination', async () => {
  const ctx = await startTestApp();
  try {
    const owner = new TestClient(ctx.baseUrl);
    await owner.loginStaff('altafawok', 'admin', '123456');

    // Create an assistant account to verify cards & attendance:collect permissions vs billing block
    const createAst = await owner.request('/api/t/altafawok/security/users', {
      method: 'POST',
      body: {
        fullName: 'أ/ سارة (مساعد)',
        username: 'ast_sara',
        role: 'assistant',
        password: 'password123',
      },
    });
    assert.equal(createAst.status, 201);

    const assistant = new TestClient(ctx.baseUrl);
    await assistant.loginStaff('altafawok', 'ast_sara', 'password123');

    // Assistant is still blocked from billing:read / billing:write
    const astBilling = await assistant.request('/api/t/altafawok/billing/overview');
    assert.equal(astBilling.status, 403);
    assert.equal(astBilling.data.error.code, 'FORBIDDEN_ROLE');

    // 1. Create student: server assigns permanent_barcode & ignores client tamper fields
    const groupsRes = await owner.request('/api/t/altafawok/rooms/overview');
    const groupId = groupsRes.data.groups[0].id;

    const newStuRes = await owner.request('/api/t/altafawok/students', {
      method: 'POST',
      body: {
        fullName: 'ياسين طارق المنحة',
        grade: '3 ثانوي',
        groupId,
        status: 'exempt',
        phone: '01088881111',
        fatherPhone: '01088882222',
        permanentBarcode: 'TAMPERED-999',
        cardStatus: 'printed',
      },
    });
    assert.equal(newStuRes.status, 201);
    const exemptStu = newStuRes.data.student;
    assert.match(exemptStu.permanent_barcode, /^CP-\d{6}$/);
    assert.notEqual(exemptStu.permanent_barcode, 'TAMPERED-999');
    assert.equal(exemptStu.card_status, 'unpaid');
    assert.equal(exemptStu.status, 'exempt');

    // Trigger protects permanent_barcode immutability in DB
    assert.throws(() => {
      ctx.db.prepare("UPDATE students SET permanent_barcode = 'CP-999999' WHERE id = ?").run(exemptStu.id);
    }, /PERMANENT_BARCODE_IMMUTABLE/);

    // Even if an overdue invoice exists for an exempt student, scanning them NEVER triggers red overdue alert
    ctx.db.prepare(`
      INSERT INTO invoices (tenant_id, branch_id, student_id, group_id, plan_type, title, amount, paid_amount, due_date, status)
      VALUES (?, ?, ?, ?, 'monthly', 'فاتورة اختبارية', 400, 0, date('now', '-5 days'), 'unpaid')
    `).run(exemptStu.tenant_id, exemptStu.branch_id, exemptStu.id, exemptStu.group_id);

    const sessRes = await owner.request('/api/t/altafawok/attendance/sessions');
    const latestSess = sessRes.data.sessions[0];

    const exemptScan = await assistant.request('/api/t/altafawok/attendance/scan', {
      method: 'POST',
      body: { sessionId: latestSess.id, identifier: `altafawok:${exemptStu.permanent_barcode}` },
    });
    assert.equal(exemptScan.status, 200);
    assert.equal(exemptScan.data.alertLevel, 'green');
    assert.equal(exemptScan.data.unpaidBalance, 0);
    assert.equal(exemptScan.data.overdueBalance, 0);
    assert.ok(exemptScan.data.alertReason.includes('إعفاء'));

    // Cross-tenant barcode prefix must be rejected
    const foreignScan = await assistant.request('/api/t/altafawok/attendance/scan', {
      method: 'POST',
      body: { sessionId: latestSess.id, identifier: `mr-ahmed:${exemptStu.permanent_barcode}` },
    });
    assert.equal(foreignScan.status, 403);
    assert.equal(foreignScan.data.error.code, 'TENANT_BARCODE_MISMATCH');

    // Repeat scan in same session flags isRepeatScan
    const repeatScan = await assistant.request('/api/t/altafawok/attendance/scan', {
      method: 'POST',
      body: { sessionId: latestSess.id, identifier: exemptStu.permanent_barcode },
    });
    assert.equal(repeatScan.status, 200);
    assert.equal(repeatScan.data.isRepeatScan, true);

    // 2. Student filters & pagination
    const stuFilterRes = await owner.request('/api/t/altafawok/students?status=exempt&page=1&limit=5');
    assert.equal(stuFilterRes.status, 200);
    assert.ok(stuFilterRes.data.students.some((s) => s.id === exemptStu.id));
    assert.ok(stuFilterRes.data.pagination);
    assert.ok(stuFilterRes.data.summary.exempt >= 2);

    const cardSingleRes = await owner.request(`/api/t/altafawok/students/${exemptStu.id}/card`);
    assert.equal(cardSingleRes.status, 200);
    assert.equal(cardSingleRes.data.permanentBarcode, exemptStu.permanent_barcode);
    assert.equal(cardSingleRes.data.qrPayload, `altafawok:${exemptStu.permanent_barcode}`);

    // 3. Cards queue & batch print (using assistant role!)
    const queueBefore = await assistant.request('/api/t/altafawok/cards/queue');
    assert.equal(queueBefore.status, 200);
    assert.ok(queueBefore.data.queue.length >= 1); // STU-1011 is seeded as queued

    const addQueue1 = await assistant.request('/api/t/altafawok/cards/queue/add', {
      method: 'POST',
      body: { studentId: exemptStu.id, collectPayment: true, cardFeeAmount: 35, method: 'cash' },
    });
    assert.equal(addQueue1.status, 200);
    assert.equal(addQueue1.data.alreadyQueued, false);
    assert.equal(addQueue1.data.student.card_status, 'queued');
    assert.equal(addQueue1.data.student.card_fee_paid, 1);
    assert.ok(addQueue1.data.payment.receipt_number.startsWith('RCP-'));

    // Idempotent re-add does not double-charge
    const addQueue2 = await assistant.request('/api/t/altafawok/cards/queue/add', {
      method: 'POST',
      body: { studentId: exemptStu.id, collectPayment: true, cardFeeAmount: 35 },
    });
    assert.equal(addQueue2.status, 200);
    assert.equal(addQueue2.data.alreadyQueued, true);

    // Queue is now >=1; verify print-shop CSV export includes queued card + permanent barcode
    const csvExportRes = await assistant.request('/api/t/altafawok/cards/queue/export-csv');
    assert.equal(csvExportRes.status, 200);
    assert.match(String(csvExportRes.headers.get('content-type') || ''), /text\/csv/i);
    assert.ok(String(csvExportRes.data).includes(exemptStu.permanent_barcode));
    assert.ok(String(csvExportRes.data).includes(`altafawok:${exemptStu.permanent_barcode}`));

    const printBatchRes = await assistant.request('/api/t/altafawok/cards/batches/print', {
      method: 'POST',
      body: {},
    });
    assert.equal(printBatchRes.status, 201);
    assert.match(printBatchRes.data.batch.batch_code, /^BATCH-\d{8}-\d{4}$/);
    assert.ok(printBatchRes.data.cards.some((c) => c.id === exemptStu.id));

    // Queue is now empty and exemptStu is 'printed' with count = 1
    const queueAfter = await assistant.request('/api/t/altafawok/cards/queue');
    assert.equal(queueAfter.data.queue.length, 0);

    const stuCardInfo = await assistant.request(`/api/t/altafawok/cards/students/${exemptStu.id}`);
    assert.equal(stuCardInfo.status, 200);
    assert.equal(stuCardInfo.data.student.card_status, 'printed');
    assert.equal(stuCardInfo.data.student.card_print_count, 1);

    // Portal token must be rejected with 401 on /cards/*
    const portalClient = new TestClient(ctx.baseUrl);
    await portalClient.loginPortal('altafawok', 'STU-1001', '1234');
    const portalCardsAttempt = await portalClient.request('/api/t/altafawok/cards/queue');
    assert.equal(portalCardsAttempt.status, 401);

    // Parent reassurance check: login by student NAME + PIN works & disambiguates siblings safely
    const nameDisambRes = await portalClient.request('/api/t/altafawok/portal/login', {
      method: 'POST',
      body: { identifier: 'أحمد محمود', pin: '1234' },
    });
    assert.equal(nameDisambRes.status, 200);
    assert.equal(nameDisambRes.data.disambiguate, true);
    assert.ok(nameDisambRes.data.candidates.length >= 2);

    const namePickRes = await portalClient.request('/api/t/altafawok/portal/login', {
      method: 'POST',
      body: { identifier: 'مريم أحمد محمود', pin: '1234' },
    });
    assert.equal(namePickRes.status, 200);
    assert.equal(namePickRes.data.authenticated, true);
    assert.equal(namePickRes.data.student.student_code, 'STU-1002');
    assert.equal(namePickRes.data.student.permanent_barcode, undefined);

    const portalDashRes = await portalClient.request('/api/t/altafawok/portal/dashboard');
    assert.equal(portalDashRes.status, 200);
    assert.equal(portalDashRes.data.reassuranceSummary.paymentState, 'unpaid');
    assert.ok(portalDashRes.data.reassuranceSummary.unpaidBalance > 0);
    assert.equal(portalDashRes.data.student.permanent_barcode, undefined);
    assert.equal(portalDashRes.data.student.card_status, undefined);

    // 4. Door roster, payment-summary counters & quick-collect by assistant
    const rosterRes = await assistant.request('/api/t/altafawok/attendance/roster');
    assert.equal(rosterRes.status, 200);
    assert.ok(rosterRes.data.students.length >= 12);

    // Scan STU-1003 (has overdue balance -> red)
    const stu3Scan = await assistant.request('/api/t/altafawok/attendance/scan', {
      method: 'POST',
      body: { sessionId: latestSess.id, identifier: 'STU-1003' },
    });
    assert.equal(stu3Scan.status, 200);
    assert.equal(stu3Scan.data.alertLevel, 'red');
    const stu3Id = stu3Scan.data.student.id;
    const stu3Due = stu3Scan.data.unpaidBalance;
    assert.ok(stu3Due > 0);

    const summaryRes = await assistant.request(`/api/t/altafawok/attendance/sessions/${latestSess.id}/payment-summary`);
    assert.equal(summaryRes.status, 200);
    assert.ok(summaryRes.data.counters.enrolledTotal >= 1);
    assert.ok(summaryRes.data.unpaidStudents.some((s) => s.id === stu3Id));

    // Assistant quick-collects full balance at door
    const qcRes = await assistant.request('/api/t/altafawok/attendance/quick-collect', {
      method: 'POST',
      body: { studentId: stu3Id, sessionId: latestSess.id, amount: stu3Due, method: 'cash' },
    });
    assert.equal(qcRes.status, 201);
    assert.ok(qcRes.data.payment.receipt_number.startsWith('RCP-'));
    assert.equal(qcRes.data.alertState.unpaidBalance, 0);
    assert.equal(qcRes.data.alertState.overdueBalance, 0);

    // 5. Billing pagination & SQL KPIs
    const billPage = await owner.request('/api/t/altafawok/billing/overview?page=1&limit=2&tab=payments');
    assert.equal(billPage.status, 200);
    assert.equal(billPage.data.payments.length, 2);
    assert.equal(billPage.data.pagination.limit, 2);
    assert.ok(billPage.data.pagination.total >= 4);
    assert.ok(billPage.data.kpis.totalRevenue > 0);

    // 6. Verify QR V2/V3/V4 and Code-128B SVGs decode with self-hosted ZXing
    const sandbox = { window: {}, TextEncoder, Uint8Array, Uint8ClampedArray, Map, Set, Array, Math, String, Number, Object, Promise, Error };
    sandbox.window = sandbox;
    vm.runInNewContext(fs.readFileSync(path.resolve('public/js/vendor/barcode-decoder.min.js'), 'utf8'), sandbox);
    vm.runInNewContext(fs.readFileSync(path.resolve('public/js/barcode-qr.js'), 'utf8'), sandbox);
    const CP = sandbox.window.CenterPro;
    const ZX = sandbox.window.CenterProZXing;

    const rasterize = (svg, scale) => {
      const vb = /viewBox="0 0 (\d+) (\d+)"/.exec(svg);
      const W = Number(vb[1]) * scale;
      const H = Number(vb[2]) * scale;
      const buf = new Uint8ClampedArray(W * H).fill(255);
      const re = /<rect x="(\d+)" y="(\d+)" width="(\d+)" height="(\d+)"/g;
      let m;
      while ((m = re.exec(svg)) !== null) {
        for (let y = Number(m[2]) * scale; y < (Number(m[2]) + Number(m[4])) * scale && y < H; y++) {
          for (let x = Number(m[1]) * scale; x < (Number(m[1]) + Number(m[3])) * scale && x < W; x++) {
            buf[y * W + x] = 0;
          }
        }
      }
      return { buf, W, H };
    };

    const qrSample = `altafawok:${exemptStu.permanent_barcode}`;
    const qrRaster = rasterize(CP.renderQrSvg(qrSample), 6);
    assert.equal(ZX.decodeGrayscale(qrRaster.buf, qrRaster.W, qrRaster.H), qrSample);

    const bcRaster = rasterize(CP.renderCode128Svg(exemptStu.permanent_barcode), 2);
    assert.equal(ZX.decodeGrayscale(bcRaster.buf, bcRaster.W, bcRaster.H), exemptStu.permanent_barcode);
  } finally {
    await ctx.cleanup();
  }
});

test('Stage 2 Security: rate limiting, token_version revocation, JSON backup/restore & portal privacy', async () => {
  const ctx = await startTestApp();
  try {
    // 1. Portal privacy: ensure ZERO card/barcode/pin fields leaked in responses or portal files
    const portalHtml = fs.readFileSync(path.resolve('public/portal.html'), 'utf8');
    const portalJs = fs.readFileSync(path.resolve('public/js/portal.js'), 'utf8');
    for (const forbidden of ['permanent_barcode', 'card_status', 'card_fee_paid', 'card_print_count']) {
      assert.ok(!portalHtml.includes(forbidden), `portal.html must not contain ${forbidden}`);
      assert.ok(!portalJs.includes(forbidden), `portal.js must not contain ${forbidden}`);
    }

    const pClient = new TestClient(ctx.baseUrl);
    const pLogin = await pClient.loginPortal('altafawok', 'STU-1001', '1234');
    assert.equal(pLogin.status, 200);
    for (const secretKey of ['permanent_barcode', 'portal_pin', 'card_status', 'card_fee_paid', 'card_print_count', 'token_version']) {
      assert.equal(pLogin.data.student[secretKey], undefined, `portal login must omit ${secretKey}`);
    }

    const pDash = await pClient.request('/api/t/altafawok/portal/dashboard');
    assert.equal(pDash.status, 200);
    for (const secretKey of ['permanent_barcode', 'portal_pin', 'card_status', 'card_fee_paid', 'card_print_count', 'token_version']) {
      assert.equal(pDash.data.student[secretKey], undefined, `portal dashboard must omit ${secretKey}`);
    }

    // 2. Staff revoke-portal invalidates active portal session immediately
    const owner = new TestClient(ctx.baseUrl);
    await owner.loginStaff('altafawok', 'admin', '123456');
    const stu1Id = pLogin.data.student.id;

    const revPortal = await owner.request(`/api/t/altafawok/students/${stu1Id}/revoke-portal`, {
      method: 'POST',
      body: { newPin: '9876' },
    });
    assert.equal(revPortal.status, 200);

    const pDashAfterRevoke = await pClient.request('/api/t/altafawok/portal/dashboard');
    assert.equal(pDashAfterRevoke.status, 401);

    // Old PIN fails, new PIN succeeds
    const pOldPin = await pClient.loginPortal('altafawok', 'STU-1001', '1234');
    assert.equal(pOldPin.status, 401);
    const pNewPin = await pClient.loginPortal('altafawok', 'STU-1001', '9876');
    assert.equal(pNewPin.status, 200);

    // 3. Staff logout-all & user session revocation via token_version
    const rec1 = new TestClient(ctx.baseUrl);
    const rec2 = new TestClient(ctx.baseUrl);
    await rec1.loginStaff('altafawok', 'receptionist', '123456');
    await rec2.loginStaff('altafawok', 'receptionist', '123456');

    const logoutAll = await rec1.request('/api/t/altafawok/auth/logout-all', { method: 'POST', body: {} });
    assert.equal(logoutAll.status, 200);

    const rec2Check = await rec2.request('/api/t/altafawok/students');
    assert.equal(rec2Check.status, 401);

    // Admin revoke-sessions for supervisor
    const sup = new TestClient(ctx.baseUrl);
    await sup.loginStaff('altafawok', 'supervisor', '123456');
    const secOv = await owner.request('/api/t/altafawok/security/overview');
    const supRow = secOv.data.users.find((u) => u.username === 'supervisor');

    const revStaff = await owner.request(`/api/t/altafawok/security/users/${supRow.id}/revoke-sessions`, {
      method: 'POST',
      body: {},
    });
    assert.equal(revStaff.status, 200);
    const supAfter = await sup.request('/api/t/altafawok/students');
    assert.equal(supAfter.status, 401);

    // 4. Auth rate limiting (429 RATE_LIMITED with retryAfterSec)
    const brute = new TestClient(ctx.baseUrl);
    for (let i = 0; i < 6; i++) {
      const r = await brute.loginStaff('altafawok', 'instructor', 'wrongpass');
      assert.equal(r.status, 401);
    }
    const blocked = await brute.loginStaff('altafawok', 'instructor', 'wrongpass');
    assert.equal(blocked.status, 429);
    assert.equal(blocked.data.error.code, 'RATE_LIMITED');
    assert.ok(blocked.data.error.details.retryAfterSec > 0);
    assert.ok(blocked.headers.get('retry-after'));

    // Also portal rate limit & superadmin rate limit
    const portalBrute = new TestClient(ctx.baseUrl);
    for (let i = 0; i < 6; i++) {
      await portalBrute.loginPortal('altafawok', 'STU-1002', '0000');
    }
    const pBlocked = await portalBrute.loginPortal('altafawok', 'STU-1002', '0000');
    assert.equal(pBlocked.status, 429);
    assert.equal(pBlocked.data.error.code, 'RATE_LIMITED');

    const adminBrute = new TestClient(ctx.baseUrl);
    for (let i = 0; i < 6; i++) {
      await adminBrute.request('/api/superadmin/login', {
        method: 'POST',
        body: { username: 'elalfy', password: 'bad' },
      });
    }
    const aBlocked = await adminBrute.request('/api/superadmin/login', {
      method: 'POST',
      body: { username: 'elalfy', password: 'bad' },
    });
    assert.equal(aBlocked.status, 429);
    assert.equal(aBlocked.data.error.code, 'RATE_LIMITED');

    // 5. Tenant JSON Backup Download & Transactional Restore (forcing tenant_id & preserving audit_logs)
    const dlRes = await owner.request('/api/t/altafawok/security/backup/download');
    assert.equal(dlRes.status, 200);
    assert.equal(dlRes.data.format, 'centerpro-tenant-backup-v1');
    const originalStuCount = dlRes.data.tables.students.length;
    assert.ok(originalStuCount >= 12);

    // Tamper tenant_id inside backup JSON to test cross-tenant forcing
    const tamperedDump = structuredClone(dlRes.data);
    for (const s of tamperedDump.tables.students) {
      s.tenant_id = 9999;
    }

    const restoreRes = await owner.request('/api/t/altafawok/security/restore', {
      method: 'POST',
      body: tamperedDump,
    });
    assert.equal(restoreRes.status, 200);
    assert.equal(restoreRes.data.ok, true);
    assert.equal(restoreRes.data.restoredCounts.students, originalStuCount);

    // Verify zero students leaked to tenant_id 9999 and audit log recorded restore
    const badTenantCnt = ctx.db.prepare('SELECT COUNT(*) AS c FROM students WHERE tenant_id = 9999').get().c;
    assert.equal(Number(badTenantCnt), 0);

    const restoreAudit = ctx.db.prepare(`
      SELECT COUNT(*) AS c FROM audit_logs WHERE action = 'TENANT_BACKUP_RESTORED'
    `).get().c;
    assert.equal(Number(restoreAudit), 1);
  } finally {
    await ctx.cleanup();
  }
});
