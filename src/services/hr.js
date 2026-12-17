import { withTransaction } from '../db/tx.js';
import { appendAuditLog } from '../security/audit.js';
import { HttpError, resolveTenantBranchId } from '../security/rbac.js';

export function openShift(db, { tenantId, branchId, userId, username, openingCash = 0 }) {
  const verifiedBranchId = resolveTenantBranchId(db, tenantId, branchId);
  const cash = Number(openingCash);
  if (!Number.isFinite(cash) || cash < 0) {
    throw new HttpError(400, 'INVALID_CASH', 'رصيد بداية الوردية غير صالح');
  }

  const existingOpen = db.prepare(`
    SELECT id FROM shifts WHERE tenant_id = ? AND branch_id = ? AND status = 'open' AND is_locked = 0
  `).get(tenantId, verifiedBranchId);
  if (existingOpen) {
    throw new HttpError(409, 'SHIFT_ALREADY_OPEN', 'توجد وردية مفتوحة حالياً لهذا الفرع — قم بتقفيلها أولاً');
  }

  const info = db.prepare(`
    INSERT INTO shifts (tenant_id, branch_id, user_id, status, is_locked, opening_cash, expected_cash)
    VALUES (?, ?, ?, 'open', 0, ?, ?)
  `).run(tenantId, verifiedBranchId, userId, cash, cash);

  const shift = db.prepare('SELECT * FROM shifts WHERE id = ? AND tenant_id = ?').get(info.lastInsertRowid, tenantId);

  appendAuditLog(db, {
    tenantId,
    userId,
    username,
    action: 'SHIFT_OPENED',
    entity: 'shifts',
    entityId: shift.id,
    details: { branchId: verifiedBranchId, openingCash: cash },
  });

  return shift;
}

export function closeShift(db, { tenantId, shiftId, countedCash, closingNotes = '', userId, username }) {
  const counted = Number(countedCash);
  if (!Number.isFinite(counted) || counted < 0) {
    throw new HttpError(400, 'INVALID_CASH', 'مبلغ الجرد الفعلي غير صالح');
  }

  return withTransaction(db, () => {
    const shift = db.prepare('SELECT * FROM shifts WHERE id = ? AND tenant_id = ?').get(shiftId, tenantId);
    if (!shift) {
      throw new HttpError(404, 'SHIFT_NOT_FOUND', 'الوردية غير موجودة');
    }
    if (shift.is_locked || shift.status === 'closed') {
      throw new HttpError(409, 'SHIFT_LOCKED', 'هذه الوردية مقفولة ومعتمدة بالفعل ولا يمكن تعديلها');
    }

    const expected = Number(shift.expected_cash || 0);
    const variance = Math.round((counted - expected) * 100) / 100;

    db.prepare(`
      UPDATE shifts
      SET status = 'closed', is_locked = 1, counted_cash = ?, variance = ?, closing_notes = ?, closed_at = datetime('now')
      WHERE id = ? AND tenant_id = ?
    `).run(counted, variance, String(closingNotes || '').trim(), shift.id, tenantId);

    const updated = db.prepare('SELECT * FROM shifts WHERE id = ? AND tenant_id = ?').get(shift.id, tenantId);

    appendAuditLog(db, {
      tenantId,
      userId,
      username,
      action: 'SHIFT_CLOSED',
      entity: 'shifts',
      entityId: updated.id,
      details: { expectedCash: expected, countedCash: counted, variance },
    });

    return updated;
  });
}

export function calculateInstructorPayroll(db, {
  tenantId,
  instructorId,
  period,
  roomRentDeduction = 0,
  userId,
  username,
}) {
  const instructor = db.prepare(`
    SELECT * FROM users WHERE id = ? AND tenant_id = ?
  `).get(instructorId, tenantId);
  if (!instructor) {
    throw new HttpError(404, 'INSTRUCTOR_NOT_FOUND', 'المدرس غير موجود');
  }

  const periodStr = String(period || new Date().toISOString().slice(0, 7)).trim();
  const rentDeduction = Math.max(0, Number(roomRentDeduction || 0));

  const revRow = db.prepare(`
    SELECT COALESCE(SUM(p.amount), 0) AS total_collected
    FROM payments p
    JOIN students s ON s.id = p.student_id AND s.tenant_id = p.tenant_id
    JOIN groups g ON g.id = s.group_id AND g.tenant_id = p.tenant_id
    WHERE p.tenant_id = ? AND g.instructor_id = ?
      AND (? = '' OR strftime('%Y-%m', p.paid_at) = ?)
  `).get(tenantId, instructor.id, periodStr, periodStr);

  const stuRow = db.prepare(`
    SELECT COUNT(*) AS student_count
    FROM students s
    JOIN groups g ON g.id = s.group_id AND g.tenant_id = s.tenant_id
    WHERE s.tenant_id = ? AND g.instructor_id = ? AND s.status != 'dropped'
  `).get(tenantId, instructor.id);

  const collected = Number(revRow?.total_collected || 0);
  const studentCount = Number(stuRow?.student_count || 0);
  const val = Number(instructor.payout_value || 0);

  let grossRevenue = collected;
  let shareBeforeRent = 0;
  if (instructor.payout_mode === 'percentage') {
    shareBeforeRent = Math.round((collected * val / 100) * 100) / 100;
  } else if (instructor.payout_mode === 'per_student') {
    grossRevenue = studentCount * val;
    shareBeforeRent = grossRevenue;
  } else {
    shareBeforeRent = val;
    grossRevenue = collected > 0 ? collected : val;
  }

  const netPayout = Math.max(0, Math.round((shareBeforeRent - rentDeduction) * 100) / 100);

  const details = {
    payoutMode: instructor.payout_mode,
    payoutValue: val,
    collectedRevenue: collected,
    studentCount,
    shareBeforeRent,
    roomRentDeduction: rentDeduction,
  };

  const info = db.prepare(`
    INSERT INTO instructor_payouts (tenant_id, instructor_id, period, gross_revenue, room_rent_deduction, net_payout, details_json)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(tenantId, instructor.id, periodStr, grossRevenue, rentDeduction, netPayout, JSON.stringify(details));

  const payout = db.prepare(`
    SELECT ip.*, u.full_name AS instructor_name
    FROM instructor_payouts ip
    JOIN users u ON u.id = ip.instructor_id
    WHERE ip.id = ? AND ip.tenant_id = ?
  `).get(info.lastInsertRowid, tenantId);

  appendAuditLog(db, {
    tenantId,
    userId,
    username,
    action: 'INSTRUCTOR_PAYROLL_CALCULATED',
    entity: 'instructor_payouts',
    entityId: payout.id,
    details: { instructorId: instructor.id, period: periodStr, netPayout },
  });

  return payout;
}
