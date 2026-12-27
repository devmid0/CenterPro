import { withTransaction } from '../db/tx.js';
import { appendAuditLog } from '../security/audit.js';
import { HttpError } from '../security/rbac.js';
import { getOpenShift, nextReceiptNumber } from './billing.js';

export function allocateTenantCounter(db, tenantId, counterKey, defaultBase = 0) {
  db.prepare(`
    INSERT INTO tenant_counters (tenant_id, counter_key, last_seq)
    VALUES (?, ?, ? + 1)
    ON CONFLICT(tenant_id, counter_key) DO UPDATE SET last_seq = last_seq + 1
  `).run(tenantId, counterKey, defaultBase);

  const row = db
    .prepare('SELECT last_seq FROM tenant_counters WHERE tenant_id = ? AND counter_key = ?')
    .get(tenantId, counterKey);
  return Number(row?.last_seq || 1);
}

export function allocatePermanentBarcode(db, tenantId) {
  const seq = allocateTenantCounter(db, tenantId, 'permanent_barcode', 0);
  return `CP-${String(seq).padStart(6, '0')}`;
}

export function allocateStudentCode(db, tenantId) {
  const seq = allocateTenantCounter(db, tenantId, 'student_code', 1000);
  return `STU-${seq}`;
}

export function getCardsQueueData(db, tenantId) {
  const queue = db.prepare(`
    SELECT s.id, s.student_code, s.permanent_barcode, s.full_name, s.grade, s.track,
           s.status, s.card_fee_paid, s.card_status, s.card_queued_at, s.card_printed_at,
           s.card_print_count, g.name AS group_name, b.name AS branch_name
    FROM students s
    LEFT JOIN groups g ON g.id = s.group_id
    LEFT JOIN branches b ON b.id = s.branch_id
    WHERE s.tenant_id = ? AND s.card_status = 'queued'
    ORDER BY s.card_queued_at ASC, s.id ASC
  `).all(tenantId);

  const countsRow = db.prepare(`
    SELECT
      SUM(CASE WHEN card_status = 'queued' THEN 1 ELSE 0 END) AS queued_count,
      SUM(CASE WHEN card_status = 'printed' THEN 1 ELSE 0 END) AS printed_count,
      SUM(CASE WHEN card_status = 'unpaid' THEN 1 ELSE 0 END) AS unpaid_count
    FROM students
    WHERE tenant_id = ? AND status != 'dropped'
  `).get(tenantId);

  const batches = db.prepare(`
    SELECT * FROM card_print_batches
    WHERE tenant_id = ?
    ORDER BY id DESC
    LIMIT 15
  `).all(tenantId);

  return {
    queue,
    counts: {
      queuedCount: Number(countsRow?.queued_count || 0),
      printedCount: Number(countsRow?.printed_count || 0),
      unpaidCount: Number(countsRow?.unpaid_count || 0),
    },
    batches,
  };
}

export function addStudentToCardQueue(db, {
  tenantId,
  studentId,
  collectPayment = false,
  cardFeeAmount = 30,
  method = 'cash',
  userId,
  username,
}) {
  const student = db.prepare('SELECT * FROM students WHERE id = ? AND tenant_id = ?').get(studentId, tenantId);
  if (!student) {
    throw new HttpError(404, 'STUDENT_NOT_FOUND', 'الطالب غير موجود');
  }

  const fee = Math.max(0, Number(cardFeeAmount || 0));
  if (collectPayment && !Number.isFinite(fee)) {
    throw new HttpError(400, 'INVALID_AMOUNT', 'رسوم الكارت غير صالحة');
  }

  return withTransaction(db, () => {
    if (student.card_status === 'queued') {
      const current = db.prepare(`
        SELECT s.*, g.name AS group_name, b.name AS branch_name
        FROM students s
        LEFT JOIN groups g ON g.id = s.group_id
        LEFT JOIN branches b ON b.id = s.branch_id
        WHERE s.id = ? AND s.tenant_id = ?
      `).get(student.id, tenantId);
      return { student: current, payment: null, alreadyQueued: true };
    }

    let payment = null;
    let nextFeePaid = Number(student.card_fee_paid || 0);
    if (collectPayment && fee > 0 && !nextFeePaid) {
      const openShift = getOpenShift(db, tenantId, student.branch_id);
      if (openShift && method === 'cash') {
        db.prepare('UPDATE shifts SET expected_cash = expected_cash + ? WHERE id = ? AND tenant_id = ?')
          .run(fee, openShift.id, tenantId);
      }
      const receiptNumber = nextReceiptNumber(db, tenantId);
      const payInfo = db.prepare(`
        INSERT INTO payments (tenant_id, branch_id, student_id, invoice_id, shift_id, receipt_number, amount, method, notes, collected_by)
        VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?)
      `).run(
        tenantId,
        student.branch_id,
        student.id,
        openShift ? openShift.id : null,
        receiptNumber,
        fee,
        method,
        'رسوم طباعة كارنيه الطالب',
        userId
      );
      payment = db.prepare('SELECT * FROM payments WHERE id = ?').get(payInfo.lastInsertRowid);
      nextFeePaid = 1;
    }

    db.prepare(`
      UPDATE students
      SET card_status = 'queued',
          card_queued_at = datetime('now'),
          card_fee_paid = ?
      WHERE id = ? AND tenant_id = ?
    `).run(nextFeePaid, student.id, tenantId);

    appendAuditLog(db, {
      tenantId,
      userId,
      username,
      action: 'CARD_QUEUED',
      entity: 'students',
      entityId: student.id,
      details: {
        studentCode: student.student_code,
        permanentBarcode: student.permanent_barcode,
        collectPayment: Boolean(collectPayment),
        cardFeeAmount: payment ? fee : 0,
      },
    });

    const updated = db.prepare(`
      SELECT s.*, g.name AS group_name, b.name AS branch_name
      FROM students s
      LEFT JOIN groups g ON g.id = s.group_id
      LEFT JOIN branches b ON b.id = s.branch_id
      WHERE s.id = ? AND s.tenant_id = ?
    `).get(student.id, tenantId);

    return { student: updated, payment, alreadyQueued: false };
  });
}

export function removeStudentFromCardQueue(db, { tenantId, studentId, userId, username }) {
  const student = db.prepare('SELECT * FROM students WHERE id = ? AND tenant_id = ?').get(studentId, tenantId);
  if (!student) {
    throw new HttpError(404, 'STUDENT_NOT_FOUND', 'الطالب غير موجود');
  }

  const nextStatus = Number(student.card_print_count || 0) > 0
    ? 'printed'
    : (Number(student.card_fee_paid || 0) ? 'unpaid' : 'unpaid');

  db.prepare(`
    UPDATE students
    SET card_status = ?, card_queued_at = NULL
    WHERE id = ? AND tenant_id = ?
  `).run(nextStatus, student.id, tenantId);

  appendAuditLog(db, {
    tenantId,
    userId,
    username,
    action: 'CARD_DEQUEUED',
    entity: 'students',
    entityId: student.id,
    details: { studentCode: student.student_code, nextStatus },
  });

  const updated = db.prepare('SELECT * FROM students WHERE id = ? AND tenant_id = ?').get(student.id, tenantId);
  return { ok: true, student: updated };
}

export function printCardBatch(db, { tenant, studentIds = null, isReprint = null, userId, username }) {
  return withTransaction(db, () => {
    let targets = [];
    if (Array.isArray(studentIds) && studentIds.length > 0) {
      const cleanIds = [...new Set(studentIds.map((x) => Number(x)).filter((x) => Number.isInteger(x) && x > 0))];
      if (cleanIds.length === 0) {
        throw new HttpError(400, 'NO_CARDS_TO_PRINT', 'يرجى تحديد طلاب للطباعة');
      }
      const placeholders = cleanIds.map(() => '?').join(',');
      targets = db.prepare(`
        SELECT s.*, g.name AS group_name, b.name AS branch_name
        FROM students s
        LEFT JOIN groups g ON g.id = s.group_id
        LEFT JOIN branches b ON b.id = s.branch_id
        WHERE s.tenant_id = ? AND s.id IN (${placeholders})
        ORDER BY s.id ASC
      `).all(tenant.id, ...cleanIds);
    } else {
      targets = db.prepare(`
        SELECT s.*, g.name AS group_name, b.name AS branch_name
        FROM students s
        LEFT JOIN groups g ON g.id = s.group_id
        LEFT JOIN branches b ON b.id = s.branch_id
        WHERE s.tenant_id = ? AND s.card_status = 'queued'
        ORDER BY s.card_queued_at ASC, s.id ASC
      `).all(tenant.id);
    }

    if (!targets.length) {
      throw new HttpError(400, 'NO_CARDS_TO_PRINT', 'قائمة طباعة الكروت فارغة حالياً');
    }

    const seq = allocateTenantCounter(db, tenant.id, 'card_batch', 0);
    const dayStr = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const batchCode = `BATCH-${dayStr}-${String(seq).padStart(4, '0')}`;
    const reprintFlag = isReprint !== null
      ? (isReprint ? 1 : 0)
      : (targets.some((s) => Number(s.card_print_count || 0) > 0) ? 1 : 0);

    const batchId = db.prepare(`
      INSERT INTO card_print_batches (tenant_id, batch_code, total_cards, is_reprint, printed_by, printed_by_username)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(tenant.id, batchCode, targets.length, reprintFlag, userId, username).lastInsertRowid;

    const logStmt = db.prepare(`
      INSERT INTO card_print_logs (tenant_id, batch_id, student_id, permanent_barcode, card_fee_collected, is_reprint)
      VALUES (?, ?, ?, ?, 0, ?)
    `);
    const updStmt = db.prepare(`
      UPDATE students
      SET card_status = 'printed',
          card_printed_at = datetime('now'),
          card_queued_at = NULL,
          card_print_count = card_print_count + 1
      WHERE id = ? AND tenant_id = ?
    `);

    for (const stu of targets) {
      const stuReprint = Number(stu.card_print_count || 0) > 0 ? 1 : 0;
      logStmt.run(tenant.id, batchId, stu.id, stu.permanent_barcode, stuReprint);
      updStmt.run(stu.id, tenant.id);
    }

    appendAuditLog(db, {
      tenantId: tenant.id,
      userId,
      username,
      action: 'CARD_BATCH_PRINTED',
      entity: 'card_print_batches',
      entityId: batchId,
      details: { batchCode, totalCards: targets.length, isReprint: Boolean(reprintFlag) },
    });

    const batch = db.prepare('SELECT * FROM card_print_batches WHERE id = ?').get(batchId);
    const cards = targets.map((s) => ({
      id: s.id,
      full_name: s.full_name,
      student_code: s.student_code,
      permanent_barcode: s.permanent_barcode,
      grade: s.grade,
      track: s.track,
      group_name: s.group_name || '',
      branch_name: s.branch_name || '',
      centerName: tenant.brand_name,
      qrPayload: `${tenant.slug}:${s.permanent_barcode}`,
      barcodeValue: s.permanent_barcode,
      card_print_count: Number(s.card_print_count || 0) + 1,
    }));

    return { batch, cards };
  });
}
