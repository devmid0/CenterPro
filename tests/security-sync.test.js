import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp, TestClient } from './helper.js';

test('5-role RBAC, audit_logs immutability, offline sync idempotency, CSV BOM & formula guard, and path traversal block', async () => {
  const ctx = await startTestApp();
  try {
    // 1. 5-role RBAC checks on altafawok
    const instructor = new TestClient(ctx.baseUrl);
    await instructor.loginStaff('altafawok', 'instructor', '123456');
    // Instructor cannot collect billing payments or create users
    const instPay = await instructor.request('/api/t/altafawok/billing/payments', {
      method: 'POST',
      body: { studentId: 1, amount: 100 },
    });
    assert.equal(instPay.status, 403);
    assert.equal(instPay.data.error.code, 'FORBIDDEN_ROLE');

    const accountant = new TestClient(ctx.baseUrl);
    await accountant.loginStaff('altafawok', 'accountant', '123456');
    // Accountant cannot grade OMR exams
    const accExam = await accountant.request('/api/t/altafawok/exams/1/grade-omr', {
      method: 'POST',
      body: { studentId: 1, studentAnswers: 'ABCDE' },
    });
    assert.equal(accExam.status, 403);
    assert.equal(accExam.data.error.code, 'FORBIDDEN_ROLE');

    const receptionist = new TestClient(ctx.baseUrl);
    await receptionist.loginStaff('altafawok', 'receptionist', '123456');
    // Receptionist cannot calculate instructor payroll
    const recPayroll = await receptionist.request('/api/t/altafawok/hr/payroll', {
      method: 'POST',
      body: { instructorId: 3, period: '2026-12' },
    });
    assert.equal(recPayroll.status, 403);
    assert.equal(recPayroll.data.error.code, 'FORBIDDEN_ROLE');

    const supervisor = new TestClient(ctx.baseUrl);
    await supervisor.loginStaff('altafawok', 'supervisor', '123456');
    // Supervisor can read security audit logs, but cannot create backup (owner/admin only)
    const supSec = await supervisor.request('/api/t/altafawok/security/overview');
    assert.equal(supSec.status, 200);
    const supBackup = await supervisor.request('/api/t/altafawok/security/backup', {
      method: 'POST',
      body: {},
    });
    assert.equal(supBackup.status, 403);
    assert.equal(supBackup.data.error.code, 'FORBIDDEN_ROLE');

    const owner = new TestClient(ctx.baseUrl);
    await owner.loginStaff('altafawok', 'admin', '123456');
    const ownerBackup = await owner.request('/api/t/altafawok/security/backup', {
      method: 'POST',
      body: {},
    });
    assert.equal(ownerBackup.status, 201);
    assert.ok(ownerBackup.data.backup.filename.endsWith('.db'));

    // 2. SQLite audit_logs immutability triggers
    assert.throws(() => {
      ctx.db.prepare(`UPDATE audit_logs SET action = 'TAMPERED' WHERE id = 1`).run();
    }, /AUDIT_LOG_IMMUTABLE/);

    assert.throws(() => {
      ctx.db.prepare(`DELETE FROM audit_logs WHERE id = 1`).run();
    }, /AUDIT_LOG_IMMUTABLE/);

    // 3. Offline sync/batch idempotency (DUPLICATE_SYNC_OP)
    const stuRes = await owner.request('/api/t/altafawok/students');
    const stu1 = stuRes.data.students.find((s) => s.student_code === 'STU-1001');
    const opId = 'offline-op-unique-999';

    const sync1 = await owner.request('/api/t/altafawok/sync/batch', {
      method: 'POST',
      body: {
        operations: [
          {
            clientOpId: opId,
            path: '/api/t/altafawok/billing/payments',
            body: { studentId: stu1.id, amount: 150, method: 'cash', notes: 'أوفلاين' },
          },
        ],
      },
    });
    assert.equal(sync1.status, 200);
    assert.equal(sync1.data.results[0].status, 'APPLIED');

    // Replay exact same clientOpId -> must return DUPLICATE_SYNC_OP and NOT create second payment
    const sync2 = await owner.request('/api/t/altafawok/sync/batch', {
      method: 'POST',
      body: {
        operations: [
          {
            clientOpId: opId,
            path: '/api/t/altafawok/billing/payments',
            body: { studentId: stu1.id, amount: 150, method: 'cash', notes: 'أوفلاين' },
          },
        ],
      },
    });
    assert.equal(sync2.status, 200);
    assert.equal(sync2.data.results[0].status, 'DUPLICATE_SYNC_OP');

    const offlinePaymentsCount = ctx.db.prepare(`
      SELECT COUNT(*) AS cnt FROM payments WHERE notes = 'أوفلاين'
    `).get();
    assert.equal(Number(offlinePaymentsCount.cnt), 1);

    // 4. UTF-8 BOM + CSV Formula Injection neutralization
    const badStu = await owner.request('/api/t/altafawok/students', {
      method: 'POST',
      body: {
        fullName: '=CMD("calc")',
        grade: '3 ثانوي',
        groupId: stu1.group_id,
        phone: '01033334444',
        fatherPhone: '01044445555',
      },
    });
    assert.equal(badStu.status, 201);

    const csvRes = await owner.request('/api/t/altafawok/security/export?entity=students');
    assert.equal(csvRes.status, 200);
    assert.deepEqual(csvRes.rawBytes.subarray(0, 3), Buffer.from([0xef, 0xbb, 0xbf]));
    assert.ok(csvRes.data.startsWith('\uFEFF'));
    assert.ok(csvRes.data.includes("'=CMD"));

    // 5. Path traversal protection on static handler
    const trav1 = await owner.request('/../server.js');
    assert.equal(trav1.status, 404);
    const trav2 = await owner.request('/%2e%2e/package.json');
    assert.equal(trav2.status, 404);

    // 6. Regression: /sync/batch -> /inventory/issue RBAC enforcement (instructor must get 403 FORBIDDEN_ROLE)
    const bkRes = await owner.request('/api/t/altafawok/inventory/booklets', {
      method: 'POST',
      body: { title: 'ملزمة اختبار صلاحيات', grade: '3 ثانوي', price: 30, printedQty: 5, minAlertQty: 1 },
    });
    assert.equal(bkRes.status, 201);
    const bkId = bkRes.data.booklet.id;

    const instSyncIssue = await instructor.request('/api/t/altafawok/sync/batch', {
      method: 'POST',
      body: {
        operations: [
          {
            clientOpId: 'inst-bypass-attempt-1',
            path: '/api/t/altafawok/inventory/issue',
            body: { bookletId: bkId, studentIdentifier: 'STU-1001', payNow: true },
          },
        ],
      },
    });
    assert.equal(instSyncIssue.status, 200);
    assert.equal(instSyncIssue.data.results[0].status, 'FAILED');
    assert.equal(instSyncIssue.data.results[0].statusCode, 403);
    assert.equal(instSyncIssue.data.results[0].data.error.code, 'FORBIDDEN_ROLE');

    // 7. Regression: Cross-tenant branchId rejection (404 BRANCH_NOT_FOUND) across endpoints & /sync/batch
    const otherBranch = ctx.db.prepare(`
      SELECT b.id FROM branches b JOIN tenants t ON t.id = b.tenant_id WHERE t.slug = 'mr-ahmed' LIMIT 1
    `).get();
    assert.ok(otherBranch);
    const foreignBranchId = otherBranch.id;

    const crossBranchCases = [
      ['/api/t/altafawok/rooms', { name: 'قاعة مخترقة', capacity: 20, branchId: foreignBranchId }],
      ['/api/t/altafawok/rooms/groups', { name: 'مجموعة مخترقة', grade: '3 ثانوي', maxCapacity: 20, branchId: foreignBranchId }],
      ['/api/t/altafawok/billing/payments', { studentId: stu1.id, amount: 50, branchId: foreignBranchId }],
      ['/api/t/altafawok/billing/invoices', { studentId: stu1.id, title: 'فاتورة', amount: 100, dueDate: '2026-12-30', branchId: foreignBranchId }],
      ['/api/t/altafawok/billing/expenses', { category: 'other', description: 'مصروف', amount: 25, branchId: foreignBranchId }],
      ['/api/t/altafawok/exams', { title: 'امتحان فرع أجنبي', grade: '3 ثانوي', answerKey: 'ABCD', branchId: foreignBranchId }],
      ['/api/t/altafawok/inventory/booklets', { title: 'ملزمة فرع أجنبي', grade: '3 ثانوي', price: 20, printedQty: 5, branchId: foreignBranchId }],
      ['/api/t/altafawok/hr/shifts/open', { openingCash: 100, branchId: foreignBranchId }],
      ['/api/t/altafawok/security/users', { fullName: 'مستخدم مخترق', username: 'hackeduser', password: 'secret', role: 'secretary', branchId: foreignBranchId }],
    ];

    for (const [endpoint, payload] of crossBranchCases) {
      const r = await owner.request(endpoint, { method: 'POST', body: payload });
      assert.equal(r.status, 404, `Expected 404 on ${endpoint}`);
      assert.equal(r.data.error.code, 'BRANCH_NOT_FOUND', `Expected BRANCH_NOT_FOUND on ${endpoint}`);
    }

    const syncCrossBranch = await owner.request('/api/t/altafawok/sync/batch', {
      method: 'POST',
      body: {
        operations: [
          {
            clientOpId: 'cross-branch-sync-pay-1',
            path: '/api/t/altafawok/billing/payments',
            body: { studentId: stu1.id, amount: 50, branchId: foreignBranchId },
          },
        ],
      },
    });
    assert.equal(syncCrossBranch.status, 200);
    assert.equal(syncCrossBranch.data.results[0].status, 'FAILED');
    assert.equal(syncCrossBranch.data.results[0].statusCode, 404);
    assert.equal(syncCrossBranch.data.results[0].data.error.code, 'BRANCH_NOT_FOUND');
  } finally {
    await ctx.cleanup();
  }
});
