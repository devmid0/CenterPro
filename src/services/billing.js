import { withTransaction } from '../db/tx.js';
import { appendAuditLog } from '../security/audit.js';
import { HttpError, resolveTenantBranchId } from '../security/rbac.js';

export function nextReceiptNumber(db, tenantId) {
  const year = new Date().getFullYear();
  db.prepare(`
    INSERT INTO receipt_counters (tenant_id, year, last_seq)
    VALUES (?, ?, 1)
    ON CONFLICT(tenant_id, year) DO UPDATE SET last_seq = last_seq + 1
  `).run(tenantId, year);
  const row = db.prepare('SELECT last_seq FROM receipt_counters WHERE tenant_id = ? AND year = ?').get(tenantId, year);
  return `RCP-${year}-${String(row.last_seq).padStart(5, '0')}`;
}

export function getOpenShift(db, tenantId, branchId = null) {
  if (branchId) {
    const branchShift = db.prepare(`
      SELECT * FROM shifts WHERE tenant_id = ? AND branch_id = ? AND status = 'open' AND is_locked = 0
      ORDER BY id DESC LIMIT 1
    `).get(tenantId, branchId);
    if (branchShift) return branchShift;
  }
  return db.prepare(`
    SELECT * FROM shifts WHERE tenant_id = ? AND status = 'open' AND is_locked = 0
    ORDER BY id DESC LIMIT 1
  `).get(tenantId);
}

export function collectPayment(db, {
  tenantId,
  branchId,
  studentId,
  invoiceId = null,
  amount,
  method = 'cash',
  notes = '',
  userId,
  username,
}) {
  const numericAmount = Number(amount);
  if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
    throw new HttpError(400, 'INVALID_AMOUNT', 'مبلغ التحصيل يجب أن يكون أكبر من صفر');
  }

  const hasExplicitBranch = branchId !== undefined && branchId !== null && String(branchId).trim() !== '';
  if (hasExplicitBranch) {
    resolveTenantBranchId(db, tenantId, branchId);
  }

  const student = db.prepare('SELECT * FROM students WHERE id = ? AND tenant_id = ?').get(studentId, tenantId);
  if (!student) {
    throw new HttpError(404, 'STUDENT_NOT_FOUND', 'الطالب غير موجود في هذا السنتر');
  }

  const effectiveBranchId = resolveTenantBranchId(db, tenantId, branchId, student.branch_id);

  return withTransaction(db, () => {
    if (invoiceId) {
      const inv = db.prepare('SELECT * FROM invoices WHERE id = ? AND tenant_id = ?').get(invoiceId, tenantId);
      if (!inv) {
        throw new HttpError(404, 'INVOICE_NOT_FOUND', 'الفاتورة غير موجودة');
      }
      if (Number(inv.student_id) !== Number(student.id)) {
        throw new HttpError(400, 'INVOICE_MISMATCH', 'الفاتورة لا تخص هذا الطالب');
      }
      const newPaid = Number(inv.paid_amount) + numericAmount;
      const newStatus = newPaid >= Number(inv.amount) - 0.001 ? 'paid' : 'partial';
      db.prepare('UPDATE invoices SET paid_amount = ?, status = ? WHERE id = ? AND tenant_id = ?')
        .run(newPaid, newStatus, inv.id, tenantId);
    }

    const openShift = getOpenShift(db, tenantId, effectiveBranchId);
    const shiftId = openShift ? openShift.id : null;
    if (openShift && method === 'cash') {
      db.prepare('UPDATE shifts SET expected_cash = expected_cash + ? WHERE id = ? AND tenant_id = ?')
        .run(numericAmount, openShift.id, tenantId);
    }

    const receiptNumber = nextReceiptNumber(db, tenantId);
    const info = db.prepare(`
      INSERT INTO payments (tenant_id, branch_id, student_id, invoice_id, shift_id, receipt_number, amount, method, notes, collected_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      tenantId,
      effectiveBranchId,
      student.id,
      invoiceId || null,
      shiftId,
      receiptNumber,
      numericAmount,
      method,
      notes,
      userId
    );

    const payment = db.prepare(`
      SELECT p.*, s.full_name AS student_name, s.student_code, b.name AS branch_name
      FROM payments p
      JOIN students s ON s.id = p.student_id
      LEFT JOIN branches b ON b.id = p.branch_id
      WHERE p.id = ? AND p.tenant_id = ?
    `).get(info.lastInsertRowid, tenantId);

    appendAuditLog(db, {
      tenantId,
      userId,
      username,
      action: 'PAYMENT_COLLECTED',
      entity: 'payments',
      entityId: payment.id,
      details: { receiptNumber, amount: numericAmount, method, studentId: student.id, shiftId },
    });

    return payment;
  });
}

export function createInvoice(db, {
  tenantId,
  branchId,
  studentId,
  planType = 'monthly',
  title,
  amount,
  dueDate,
  userId,
  username,
}) {
  const numericAmount = Number(amount);
  if (!Number.isFinite(numericAmount) || numericAmount < 0) {
    throw new HttpError(400, 'INVALID_AMOUNT', 'قيمة الفاتورة غير صالحة');
  }
  const hasExplicitBranch = branchId !== undefined && branchId !== null && String(branchId).trim() !== '';
  if (hasExplicitBranch) {
    resolveTenantBranchId(db, tenantId, branchId);
  }
  const student = db.prepare('SELECT * FROM students WHERE id = ? AND tenant_id = ?').get(studentId, tenantId);
  if (!student) {
    throw new HttpError(404, 'STUDENT_NOT_FOUND', 'الطالب غير موجود');
  }
  const effectiveBranchId = resolveTenantBranchId(db, tenantId, branchId, student.branch_id);
  const info = db.prepare(`
    INSERT INTO invoices (tenant_id, branch_id, student_id, group_id, plan_type, title, amount, paid_amount, due_date, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, 'unpaid')
  `).run(tenantId, effectiveBranchId, student.id, student.group_id, planType, String(title).trim(), numericAmount, dueDate);

  const invoice = db.prepare(`
    SELECT i.*, s.full_name AS student_name, s.student_code
    FROM invoices i
    JOIN students s ON s.id = i.student_id
    WHERE i.id = ? AND i.tenant_id = ?
  `).get(info.lastInsertRowid, tenantId);

  appendAuditLog(db, {
    tenantId,
    userId,
    username,
    action: 'INVOICE_CREATED',
    entity: 'invoices',
    entityId: invoice.id,
    details: { studentId: student.id, amount: numericAmount, title },
  });

  return invoice;
}

export function recordExpense(db, {
  tenantId,
  branchId,
  category,
  description,
  amount,
  expenseDate,
  userId,
  username,
}) {
  const numericAmount = Number(amount);
  if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
    throw new HttpError(400, 'INVALID_AMOUNT', 'مبلغ المصروف يجب أن يكون أكبر من صفر');
  }
  const verifiedBranchId = resolveTenantBranchId(db, tenantId, branchId);

  return withTransaction(db, () => {
    const openShift = getOpenShift(db, tenantId, verifiedBranchId);
    const shiftId = openShift ? openShift.id : null;
    if (openShift) {
      db.prepare('UPDATE shifts SET expected_cash = expected_cash - ? WHERE id = ? AND tenant_id = ?')
        .run(numericAmount, openShift.id, tenantId);
    }

    const info = db.prepare(`
      INSERT INTO expenses (tenant_id, branch_id, shift_id, category, description, amount, expense_date, recorded_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(tenantId, verifiedBranchId, shiftId, category, String(description).trim(), numericAmount, expenseDate, userId);

    const expense = db.prepare('SELECT * FROM expenses WHERE id = ? AND tenant_id = ?').get(info.lastInsertRowid, tenantId);

    appendAuditLog(db, {
      tenantId,
      userId,
      username,
      action: 'EXPENSE_RECORDED',
      entity: 'expenses',
      entityId: expense.id,
      details: { category, amount: numericAmount, shiftId },
    });

    return expense;
  });
}
