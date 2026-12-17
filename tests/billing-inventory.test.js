import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp, TestClient } from './helper.js';

test('Sequential RCP receipts, Booklet guards, Shift locking/variance & Student group transfer', async () => {
  const ctx = await startTestApp();
  try {
    const client = new TestClient(ctx.baseUrl);
    await client.loginStaff('altafawok', 'admin', '123456');

    const stuRes = await client.request('/api/t/altafawok/students');
    const stu1 = stuRes.data.students.find((s) => s.student_code === 'STU-1001');
    const stu2 = stuRes.data.students.find((s) => s.student_code === 'STU-1002');
    const stu3 = stuRes.data.students.find((s) => s.student_code === 'STU-1003');

    // 1. Sequential non-repeating RCP-YYYY-NNNNN receipts
    const p1 = await client.request('/api/t/altafawok/billing/payments', {
      method: 'POST',
      body: { studentId: stu1.id, amount: 200, method: 'cash', notes: 'دفعة 1' },
    });
    assert.equal(p1.status, 201);
    const p2 = await client.request('/api/t/altafawok/billing/payments', {
      method: 'POST',
      body: { studentId: stu2.id, amount: 350, method: 'cash', notes: 'دفعة 2' },
    });
    assert.equal(p2.status, 201);

    const r1 = p1.data.payment.receipt_number;
    const r2 = p2.data.payment.receipt_number;
    assert.match(r1, /^RCP-\d{4}-\d{5}$/);
    assert.match(r2, /^RCP-\d{4}-\d{5}$/);
    assert.notEqual(r1, r2);
    const seq1 = Number(r1.split('-')[2]);
    const seq2 = Number(r2.split('-')[2]);
    assert.equal(seq2, seq1 + 1);

    // 2. Booklet inventory rules: BOOKLET_UNPAID, BOOKLET_ALREADY_ISSUED, OUT_OF_STOCK
    const bkRes = await client.request('/api/t/altafawok/inventory/booklets', {
      method: 'POST',
      body: { title: 'ملزمة مراجعة محدودة', grade: '3 ثانوي', price: 50, printedQty: 1, minAlertQty: 1 },
    });
    assert.equal(bkRes.status, 201);
    const bkId = bkRes.data.booklet.id;

    const unpaidRes = await client.request('/api/t/altafawok/inventory/issue', {
      method: 'POST',
      body: { bookletId: bkId, studentIdentifier: 'STU-1001', payNow: false },
    });
    assert.equal(unpaidRes.status, 402);
    assert.equal(unpaidRes.data.error.code, 'BOOKLET_UNPAID');

    const okIssue = await client.request('/api/t/altafawok/inventory/issue', {
      method: 'POST',
      body: { bookletId: bkId, studentIdentifier: 'STU-1001', payNow: true },
    });
    assert.equal(okIssue.status, 201);
    assert.equal(okIssue.data.issuance.remaining_qty, 0);

    const dupIssue = await client.request('/api/t/altafawok/inventory/issue', {
      method: 'POST',
      body: { bookletId: bkId, studentIdentifier: 'STU-1001', payNow: true },
    });
    assert.equal(dupIssue.status, 409);
    assert.equal(dupIssue.data.error.code, 'BOOKLET_ALREADY_ISSUED');

    const oosIssue = await client.request('/api/t/altafawok/inventory/issue', {
      method: 'POST',
      body: { bookletId: bkId, studentIdentifier: 'STU-1002', payNow: true },
    });
    assert.equal(oosIssue.status, 409);
    assert.equal(oosIssue.data.error.code, 'OUT_OF_STOCK');

    // Empty or whitespace-only studentIdentifier MUST return 400 MISSING_STUDENT (never wildcard LIKE '%%')
    for (const emptyId of ['', '   ']) {
      const emptyIssue = await client.request('/api/t/altafawok/inventory/issue', {
        method: 'POST',
        body: { bookletId: bkId, studentIdentifier: emptyId, payNow: true },
      });
      assert.equal(emptyIssue.status, 400);
      assert.equal(emptyIssue.data.error.code, 'MISSING_STUDENT');
    }

    const syncEmptyIssue = await client.request('/api/t/altafawok/sync/batch', {
      method: 'POST',
      body: {
        operations: [
          {
            clientOpId: 'empty-student-sync-1',
            path: '/api/t/altafawok/inventory/issue',
            body: { bookletId: bkId, studentIdentifier: '   ', payNow: true },
          },
        ],
      },
    });
    assert.equal(syncEmptyIssue.status, 200);
    assert.equal(syncEmptyIssue.data.results[0].status, 'FAILED');
    assert.equal(syncEmptyIssue.data.results[0].statusCode, 400);
    assert.equal(syncEmptyIssue.data.results[0].data.error.code, 'MISSING_STUDENT');

    // 3. Shift closing variance + SHIFT_LOCKED
    const hrRes = await client.request('/api/t/altafawok/hr/overview');
    const openShift = hrRes.data.openShift;
    assert.ok(openShift);

    const counted = Number(openShift.expected_cash) - 50;
    const closeRes = await client.request(`/api/t/altafawok/hr/shifts/${openShift.id}/close`, {
      method: 'POST',
      body: { countedCash: counted, closingNotes: 'عجز 50 جنيه' },
    });
    assert.equal(closeRes.status, 200);
    assert.equal(closeRes.data.shift.variance, -50);
    assert.equal(closeRes.data.shift.is_locked, 1);

    const reCloseRes = await client.request(`/api/t/altafawok/hr/shifts/${openShift.id}/close`, {
      method: 'POST',
      body: { countedCash: counted },
    });
    assert.equal(reCloseRes.status, 409);
    assert.equal(reCloseRes.data.error.code, 'SHIFT_LOCKED');

    // 4. Student group transfer preserves historical records and migrates open invoices
    const roomsRes = await client.request('/api/t/altafawok/rooms/overview');
    const targetGroup = roomsRes.data.groups.find((g) => g.id !== stu3.group_id);
    const trRes = await client.request(`/api/t/altafawok/students/${stu3.id}/transfer`, {
      method: 'POST',
      body: { toGroupId: targetGroup.id, reason: 'تعديل مواعيد المدرسة' },
    });
    assert.equal(trRes.status, 200);
    assert.equal(trRes.data.student.group_id, targetGroup.id);

    const stu3UnpaidInv = ctx.db.prepare(`
      SELECT group_id FROM invoices WHERE student_id = ? AND status != 'paid'
    `).get(stu3.id);
    assert.equal(stu3UnpaidInv.group_id, targetGroup.id);
  } finally {
    await ctx.cleanup();
  }
});
