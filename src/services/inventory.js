import { withTransaction } from '../db/tx.js';
import { appendAuditLog } from '../security/audit.js';
import { HttpError } from '../security/rbac.js';
import { getOpenShift, nextReceiptNumber } from './billing.js';

export function issueBooklet(db, {
  tenantId,
  bookletId,
  studentIdentifier,
  payNow = true,
  userId,
  username,
}) {
  if (!payNow) {
    throw new HttpError(402, 'BOOKLET_UNPAID', 'لا يمكن تسليم الملزمة قبل تحصيل ثمنها أو تأكيد الدفع');
  }

  const booklet = db.prepare('SELECT * FROM booklets WHERE id = ? AND tenant_id = ?').get(bookletId, tenantId);
  if (!booklet) {
    throw new HttpError(404, 'BOOKLET_NOT_FOUND', 'الملزمة غير موجودة');
  }

  const rawStu = String(studentIdentifier || '').trim();
  if (!rawStu) {
    throw new HttpError(400, 'MISSING_STUDENT', 'يرجى تحديد كود الطالب أو اسمه');
  }
  const student = db.prepare(`
    SELECT * FROM students
    WHERE tenant_id = ? AND (UPPER(student_code) = UPPER(?) OR CAST(id AS TEXT) = ? OR full_name LIKE ?)
    LIMIT 1
  `).get(tenantId, rawStu, rawStu, `%${rawStu}%`);
  if (!student) {
    throw new HttpError(404, 'STUDENT_NOT_FOUND', 'الطالب غير موجود');
  }

  return withTransaction(db, () => {
    const duplicate = db.prepare(`
      SELECT id FROM booklet_issuances WHERE tenant_id = ? AND booklet_id = ? AND student_id = ?
    `).get(tenantId, booklet.id, student.id);
    if (duplicate) {
      throw new HttpError(409, 'BOOKLET_ALREADY_ISSUED', `تم تسليم "${booklet.title}" لهذا الطالب مسبقاً — ممنوع التكرار`);
    }

    const freshBooklet = db.prepare('SELECT * FROM booklets WHERE id = ? AND tenant_id = ?').get(booklet.id, tenantId);
    if (Number(freshBooklet.remaining_qty) <= 0) {
      throw new HttpError(409, 'OUT_OF_STOCK', `نفذت كمية "${freshBooklet.title}" من المخزن`);
    }

    db.prepare(`
      UPDATE booklets
      SET issued_qty = issued_qty + 1, remaining_qty = remaining_qty - 1
      WHERE id = ? AND tenant_id = ?
    `).run(booklet.id, tenantId);

    let receiptNumber = '';
    const price = Number(freshBooklet.price || 0);
    if (price > 0) {
      receiptNumber = nextReceiptNumber(db, tenantId);
      const openShift = getOpenShift(db, tenantId, student.branch_id);
      if (openShift) {
        db.prepare('UPDATE shifts SET expected_cash = expected_cash + ? WHERE id = ? AND tenant_id = ?')
          .run(price, openShift.id, tenantId);
      }
      db.prepare(`
        INSERT INTO payments (tenant_id, branch_id, student_id, invoice_id, shift_id, receipt_number, amount, method, notes, collected_by)
        VALUES (?, ?, ?, NULL, ?, ?, ?, 'cash', ?, ?)
      `).run(
        tenantId,
        student.branch_id,
        student.id,
        openShift ? openShift.id : null,
        receiptNumber,
        price,
        `ملزمة: ${freshBooklet.title}`,
        userId
      );
    }

    const info = db.prepare(`
      INSERT INTO booklet_issuances (tenant_id, booklet_id, student_id, amount, is_paid, receipt_number, issued_by)
      VALUES (?, ?, ?, ?, 1, ?, ?)
    `).run(tenantId, booklet.id, student.id, price, receiptNumber, userId);

    const issuance = db.prepare(`
      SELECT bi.*, b.title AS booklet_title, b.remaining_qty, s.full_name AS student_name, s.student_code
      FROM booklet_issuances bi
      JOIN booklets b ON b.id = bi.booklet_id
      JOIN students s ON s.id = bi.student_id
      WHERE bi.id = ? AND bi.tenant_id = ?
    `).get(info.lastInsertRowid, tenantId);

    appendAuditLog(db, {
      tenantId,
      userId,
      username,
      action: 'BOOKLET_ISSUED',
      entity: 'booklet_issuances',
      entityId: issuance.id,
      details: { bookletId: booklet.id, studentId: student.id, price, receiptNumber },
    });

    return issuance;
  });
}
