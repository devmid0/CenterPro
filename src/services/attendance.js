import { withTransaction } from '../db/tx.js';
import { appendAuditLog } from '../security/audit.js';
import { HttpError } from '../security/rbac.js';
import { getOpenShift, nextReceiptNumber } from './billing.js';

export function getStudentAlertState(db, tenantId, studentId) {
  const stu = db
    .prepare('SELECT id, status FROM students WHERE id = ? AND tenant_id = ?')
    .get(studentId, tenantId);
  const isExempt = stu?.status === 'exempt';

  let overdueBalance = 0;
  let unpaidBalance = 0;
  if (!isExempt) {
    const overdueRow = db.prepare(`
      SELECT COALESCE(SUM(amount - paid_amount), 0) AS overdue_balance, COUNT(*) AS overdue_count
      FROM invoices
      WHERE tenant_id = ? AND student_id = ? AND status IN ('unpaid', 'partial') AND date(due_date) <= date('now')
    `).get(tenantId, studentId);

    const unpaidAnyRow = db.prepare(`
      SELECT COALESCE(SUM(amount - paid_amount), 0) AS unpaid_balance
      FROM invoices
      WHERE tenant_id = ? AND student_id = ? AND status IN ('unpaid', 'partial')
    `).get(tenantId, studentId);

    overdueBalance = Number(overdueRow?.overdue_balance || 0);
    unpaidBalance = Number(unpaidAnyRow?.unpaid_balance || 0);
  }

  const absenceRow = db.prepare(`
    SELECT COUNT(*) AS absence_count
    FROM attendance_records
    WHERE tenant_id = ? AND student_id = ? AND status = 'absent'
  `).get(tenantId, studentId);

  const priorAbsences = Number(absenceRow?.absence_count || 0);

  const reasons = [];
  if (overdueBalance > 0) {
    reasons.push(`متأخرات مالية مستحقة ${overdueBalance.toFixed(0)} ج.م`);
  }
  if (priorAbsences > 0) {
    reasons.push(`لديه ${priorAbsences} حصة غياب غير معوّضة`);
  }

  let alertReason;
  if (isExempt) {
    alertReason = reasons.length > 0
      ? `طالب منحة / إعفاء • ${reasons.join(' + ')}`
      : 'طالب منحة / إعفاء — دخول معتمد';
  } else {
    alertReason = reasons.length > 0 ? reasons.join(' + ') : 'سداد ساري وانتظام ممتاز';
  }

  return {
    alertLevel: reasons.length > 0 ? 'red' : 'green',
    alertReason,
    overdueBalance,
    unpaidBalance,
    priorAbsences,
    isExempt,
  };
}

export function getAttendanceRoster(db, tenantId, branchId = null) {
  const brClause = branchId ? 'AND s.branch_id = ?' : '';
  const params = branchId ? [tenantId, branchId] : [tenantId];

  return db.prepare(`
    SELECT
      s.id,
      s.student_code,
      s.permanent_barcode,
      s.full_name,
      s.grade,
      s.group_id,
      g.name AS group_name,
      s.branch_id,
      s.status,
      s.card_status,
      s.card_fee_paid,
      CASE WHEN s.status = 'exempt' THEN 0 ELSE COALESCE((
        SELECT SUM(i.amount - i.paid_amount)
        FROM invoices i
        WHERE i.tenant_id = s.tenant_id AND i.student_id = s.id AND i.status IN ('unpaid', 'partial')
      ), 0) END AS unpaid_balance,
      CASE WHEN s.status = 'exempt' THEN 0 ELSE COALESCE((
        SELECT SUM(i.amount - i.paid_amount)
        FROM invoices i
        WHERE i.tenant_id = s.tenant_id AND i.student_id = s.id AND i.status IN ('unpaid', 'partial') AND date(i.due_date) <= date('now')
      ), 0) END AS overdue_balance,
      (
        SELECT COUNT(*)
        FROM attendance_records ar
        WHERE ar.tenant_id = s.tenant_id AND ar.student_id = s.id AND ar.status = 'absent'
      ) AS prior_absences
    FROM students s
    LEFT JOIN groups g ON g.id = s.group_id
    WHERE s.tenant_id = ? AND s.status != 'dropped' ${brClause}
    ORDER BY s.id ASC
  `).all(...params);
}

export function getSessionPaymentSummaryData(db, tenantId, sessionId) {
  const session = db.prepare('SELECT * FROM attendance_sessions WHERE id = ? AND tenant_id = ?').get(sessionId, tenantId);
  if (!session) {
    throw new HttpError(404, 'SESSION_NOT_FOUND', 'الحصة غير موجودة');
  }

  const records = db.prepare(`
    SELECT ar.*, s.student_code, s.permanent_barcode, s.full_name, s.phone, s.father_phone, s.status AS student_status,
      CASE WHEN s.status = 'exempt' THEN 0 ELSE COALESCE((
        SELECT SUM(i.amount - i.paid_amount)
        FROM invoices i
        WHERE i.tenant_id = ar.tenant_id AND i.student_id = ar.student_id AND i.status IN ('unpaid', 'partial') AND date(i.due_date) <= date('now')
      ), 0) END AS overdue_balance,
      CASE WHEN s.status = 'exempt' THEN 0 ELSE COALESCE((
        SELECT SUM(i.amount - i.paid_amount)
        FROM invoices i
        WHERE i.tenant_id = ar.tenant_id AND i.student_id = ar.student_id AND i.status IN ('unpaid', 'partial')
      ), 0) END AS unpaid_balance
    FROM attendance_records ar
    JOIN students s ON s.id = ar.student_id
    WHERE ar.tenant_id = ? AND ar.session_id = ?
    ORDER BY ar.scanned_at DESC, ar.id DESC
  `).all(tenantId, sessionId);

  const enrolled = db.prepare(`
    SELECT
      s.id,
      s.student_code,
      s.permanent_barcode,
      s.full_name,
      s.status AS student_status,
      g.name AS group_name,
      ar.status AS attendance_status,
      ar.scanned_at,
      CASE WHEN s.status = 'exempt' THEN 0 ELSE COALESCE((
        SELECT SUM(i.amount - i.paid_amount)
        FROM invoices i
        WHERE i.tenant_id = s.tenant_id AND i.student_id = s.id AND i.status IN ('unpaid', 'partial')
      ), 0) END AS unpaid_balance,
      CASE WHEN s.status = 'exempt' THEN 0 ELSE COALESCE((
        SELECT SUM(i.amount - i.paid_amount)
        FROM invoices i
        WHERE i.tenant_id = s.tenant_id AND i.student_id = s.id AND i.status IN ('unpaid', 'partial') AND date(i.due_date) <= date('now')
      ), 0) END AS overdue_balance
    FROM students s
    LEFT JOIN groups g ON g.id = s.group_id
    LEFT JOIN attendance_records ar ON ar.tenant_id = s.tenant_id AND ar.session_id = ? AND ar.student_id = s.id
    WHERE s.tenant_id = ? AND s.group_id = ? AND s.status != 'dropped'
    ORDER BY s.full_name ASC
  `).all(sessionId, tenantId, session.group_id);

  const paidStudents = [];
  const unpaidStudents = [];
  let exemptCount = 0;

  for (const stu of enrolled) {
    if (stu.student_status === 'exempt') {
      exemptCount += 1;
      paidStudents.push(stu);
    } else if (Number(stu.unpaid_balance || 0) <= 0) {
      paidStudents.push(stu);
    } else {
      unpaidStudents.push(stu);
    }
  }

  let presentCount = 0;
  let absentCount = 0;
  for (const r of records) {
    if (['present', 'late', 'makeup'].includes(r.status)) presentCount += 1;
    else if (r.status === 'absent') absentCount += 1;
  }

  const openAbsences = db.prepare(`
    SELECT ar.session_id, ats.title AS session_title, ats.session_date, s.id AS student_id, s.student_code, s.full_name
    FROM attendance_records ar
    JOIN attendance_sessions ats ON ats.id = ar.session_id
    JOIN students s ON s.id = ar.student_id
    WHERE ar.tenant_id = ? AND ar.status = 'absent'
    ORDER BY ats.session_date DESC
  `).all(tenantId);

  return {
    session,
    counters: {
      enrolledTotal: enrolled.length,
      presentCount,
      absentCount,
      paidCount: paidStudents.length,
      unpaidCount: unpaidStudents.length,
      exemptCount,
    },
    records,
    paidStudents,
    unpaidStudents,
    openAbsences,
  };
}

export function scanStudentAttendance(db, {
  tenantId,
  tenantSlug = null,
  userId,
  username,
  sessionId,
  identifier,
  isMakeup = false,
  makeupForSessionId = null,
}) {
  const session = db.prepare(`
    SELECT * FROM attendance_sessions WHERE id = ? AND tenant_id = ?
  `).get(sessionId, tenantId);
  if (!session) {
    throw new HttpError(404, 'SESSION_NOT_FOUND', 'الحصة غير موجودة');
  }

  const rawId = String(identifier || '').trim();
  if (!rawId) {
    throw new HttpError(400, 'MISSING_IDENTIFIER', 'يرجى إدخال كود الطالب أو مسح الباركود');
  }

  let lookupCode = rawId;
  if (rawId.includes(':')) {
    const colonIdx = rawId.indexOf(':');
    const scannedSlug = rawId.slice(0, colonIdx).trim().toLowerCase();
    lookupCode = rawId.slice(colonIdx + 1).trim();
    const expectedSlug = tenantSlug
      || db.prepare('SELECT slug FROM tenants WHERE id = ?').get(tenantId)?.slug
      || '';
    if (scannedSlug && expectedSlug && scannedSlug !== String(expectedSlug).toLowerCase()) {
      throw new HttpError(403, 'TENANT_BARCODE_MISMATCH', 'هذا الكارنيه يتبع لسنتر آخر ولا يمكن مسحه هنا');
    }
  }

  if (!lookupCode) {
    throw new HttpError(400, 'MISSING_IDENTIFIER', 'يرجى إدخال كود الطالب أو مسح الباركود');
  }

  const student = db.prepare(`
    SELECT s.*, g.name AS group_name
    FROM students s
    LEFT JOIN groups g ON g.id = s.group_id
    WHERE s.tenant_id = ?
      AND (UPPER(s.permanent_barcode) = UPPER(?) OR UPPER(s.student_code) = UPPER(?) OR CAST(s.id AS TEXT) = ?)
  `).get(tenantId, lookupCode, lookupCode, lookupCode);

  if (!student) {
    throw new HttpError(404, 'STUDENT_NOT_FOUND', `لم يتم العثور على طالب بالكود: ${lookupCode}`);
  }

  return withTransaction(db, () => {
    let compensatedCleared = false;
    if (isMakeup && makeupForSessionId) {
      const targetSess = db.prepare('SELECT id FROM attendance_sessions WHERE id = ? AND tenant_id = ?').get(makeupForSessionId, tenantId);
      if (!targetSess) {
        throw new HttpError(404, 'MAKEUP_SESSION_NOT_FOUND', 'الحصة المراد تعويضها غير موجودة');
      }
      const origAbsent = db.prepare(`
        SELECT id FROM attendance_records
        WHERE tenant_id = ? AND session_id = ? AND student_id = ? AND status = 'absent'
      `).get(tenantId, makeupForSessionId, student.id);
      if (origAbsent) {
        db.prepare(`
          UPDATE attendance_records
          SET status = 'compensated', alert_reason = 'تم تعويض الغياب'
          WHERE id = ? AND tenant_id = ?
        `).run(origAbsent.id, tenantId);
        compensatedCleared = true;
      }
    }

    const alertState = getStudentAlertState(db, tenantId, student.id);
    const status = isMakeup ? 'makeup' : 'present';

    const existingInSession = db.prepare(`
      SELECT id, status FROM attendance_records WHERE tenant_id = ? AND session_id = ? AND student_id = ?
    `).get(tenantId, sessionId, student.id);

    const isRepeatScan = Boolean(
      existingInSession && ['present', 'late', 'makeup'].includes(existingInSession.status)
    );

    if (existingInSession) {
      db.prepare(`
        UPDATE attendance_records
        SET status = ?, is_makeup = ?, makeup_for_session_id = ?, alert_level = ?, alert_reason = ?, recorded_by = ?, scanned_at = datetime('now')
        WHERE id = ? AND tenant_id = ?
      `).run(
        status,
        isMakeup ? 1 : 0,
        makeupForSessionId || null,
        alertState.alertLevel,
        alertState.alertReason,
        userId,
        existingInSession.id,
        tenantId
      );
    } else {
      db.prepare(`
        INSERT INTO attendance_records
          (tenant_id, session_id, student_id, status, is_makeup, makeup_for_session_id, alert_level, alert_reason, recorded_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        tenantId,
        sessionId,
        student.id,
        status,
        isMakeup ? 1 : 0,
        makeupForSessionId || null,
        alertState.alertLevel,
        alertState.alertReason,
        userId
      );
    }

    const record = db.prepare(`
      SELECT ar.*, s.student_code, s.permanent_barcode, s.full_name, s.phone, s.father_phone
      FROM attendance_records ar
      JOIN students s ON s.id = ar.student_id
      WHERE ar.tenant_id = ? AND ar.session_id = ? AND ar.student_id = ?
    `).get(tenantId, sessionId, student.id);

    appendAuditLog(db, {
      tenantId,
      userId,
      username,
      action: isMakeup ? 'ATTENDANCE_MAKEUP_SCAN' : 'ATTENDANCE_SCAN',
      entity: 'attendance_records',
      entityId: record.id,
      details: {
        studentId: student.id,
        studentCode: student.student_code,
        permanentBarcode: student.permanent_barcode,
        sessionId,
        alertLevel: alertState.alertLevel,
        compensatedCleared,
        isRepeatScan,
      },
    });

    return {
      record,
      student,
      alertLevel: alertState.alertLevel,
      alertReason: alertState.alertReason,
      overdueBalance: alertState.overdueBalance,
      unpaidBalance: alertState.unpaidBalance,
      priorAbsences: alertState.priorAbsences,
      compensatedCleared,
      isRepeatScan,
    };
  });
}

export function quickCollectAtDoor(db, {
  tenantId,
  userId,
  username,
  studentId,
  sessionId = null,
  amount,
  method = 'cash',
  notes = '',
}) {
  const numericAmount = Number(amount);
  if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
    throw new HttpError(400, 'INVALID_AMOUNT', 'مبلغ التحصيل يجب أن يكون أكبر من صفر');
  }

  const student = db.prepare('SELECT * FROM students WHERE id = ? AND tenant_id = ?').get(studentId, tenantId);
  if (!student) {
    throw new HttpError(404, 'STUDENT_NOT_FOUND', 'الطالب غير موجود');
  }

  return withTransaction(db, () => {
    const unpaidInvoices = db.prepare(`
      SELECT * FROM invoices
      WHERE tenant_id = ? AND student_id = ? AND status IN ('unpaid', 'partial')
      ORDER BY date(due_date) ASC, id ASC
    `).all(tenantId, student.id);

    let remaining = numericAmount;
    let linkedInvoiceId = null;

    for (const inv of unpaidInvoices) {
      if (remaining <= 0) break;
      const due = Math.max(0, Number(inv.amount) - Number(inv.paid_amount));
      if (due <= 0) continue;
      const apply = Math.min(remaining, due);
      const newPaid = Number(inv.paid_amount) + apply;
      const newStatus = newPaid >= Number(inv.amount) - 0.001 ? 'paid' : 'partial';
      db.prepare('UPDATE invoices SET paid_amount = ?, status = ? WHERE id = ? AND tenant_id = ?')
        .run(newPaid, newStatus, inv.id, tenantId);
      if (!linkedInvoiceId) linkedInvoiceId = inv.id;
      remaining -= apply;
    }

    if (unpaidInvoices.length === 0) {
      const today = new Date().toISOString().slice(0, 10);
      const doorInvId = db.prepare(`
        INSERT INTO invoices (tenant_id, branch_id, student_id, group_id, plan_type, title, amount, paid_amount, due_date, status)
        VALUES (?, ?, ?, ?, 'monthly', 'تحصيل سريع على الباب', ?, ?, ?, 'paid')
      `).run(tenantId, student.branch_id, student.id, student.group_id, numericAmount, numericAmount, today).lastInsertRowid;
      linkedInvoiceId = doorInvId;
    }

    const openShift = getOpenShift(db, tenantId, student.branch_id);
    const shiftId = openShift ? openShift.id : null;
    if (openShift && method === 'cash') {
      db.prepare('UPDATE shifts SET expected_cash = expected_cash + ? WHERE id = ? AND tenant_id = ?')
        .run(numericAmount, openShift.id, tenantId);
    }

    const receiptNumber = nextReceiptNumber(db, tenantId);
    const payInfo = db.prepare(`
      INSERT INTO payments (tenant_id, branch_id, student_id, invoice_id, shift_id, receipt_number, amount, method, notes, collected_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      tenantId,
      student.branch_id,
      student.id,
      linkedInvoiceId,
      shiftId,
      receiptNumber,
      numericAmount,
      method,
      notes || 'تحصيل سريع على الباب',
      userId
    );

    const payment = db.prepare(`
      SELECT p.*, s.full_name AS student_name, s.student_code, s.permanent_barcode, b.name AS branch_name
      FROM payments p
      JOIN students s ON s.id = p.student_id
      LEFT JOIN branches b ON b.id = p.branch_id
      WHERE p.id = ? AND p.tenant_id = ?
    `).get(payInfo.lastInsertRowid, tenantId);

    const alertState = getStudentAlertState(db, tenantId, student.id);

    if (sessionId) {
      db.prepare(`
        UPDATE attendance_records
        SET alert_level = ?, alert_reason = ?
        WHERE tenant_id = ? AND session_id = ? AND student_id = ?
      `).run(alertState.alertLevel, alertState.alertReason, tenantId, sessionId, student.id);
    }

    appendAuditLog(db, {
      tenantId,
      userId,
      username,
      action: 'ATTENDANCE_QUICK_COLLECT',
      entity: 'payments',
      entityId: payment.id,
      details: {
        studentId: student.id,
        studentCode: student.student_code,
        sessionId: sessionId || null,
        amount: numericAmount,
        method,
        receiptNumber,
        alertLevel: alertState.alertLevel,
      },
    });

    const summary = sessionId ? getSessionPaymentSummaryData(db, tenantId, sessionId) : null;
    return {
      payment,
      alertState,
      counters: summary ? summary.counters : null,
    };
  });
}

export function sweepSessionAbsentees(db, { tenantId, sessionId, userId, username }) {
  const session = db.prepare('SELECT * FROM attendance_sessions WHERE id = ? AND tenant_id = ?').get(sessionId, tenantId);
  if (!session) {
    throw new HttpError(404, 'SESSION_NOT_FOUND', 'الحصة غير موجودة');
  }

  return withTransaction(db, () => {
    const missingStudents = db.prepare(`
      SELECT s.id, s.full_name, s.student_code
      FROM students s
      WHERE s.tenant_id = ? AND s.group_id = ? AND s.status IN ('active', 'exempt')
        AND NOT EXISTS (
          SELECT 1 FROM attendance_records ar
          WHERE ar.tenant_id = ? AND ar.session_id = ? AND ar.student_id = s.id
        )
    `).all(tenantId, session.group_id, tenantId, sessionId);

    const insertStmt = db.prepare(`
      INSERT INTO attendance_records (tenant_id, session_id, student_id, status, is_makeup, alert_level, alert_reason, recorded_by)
      VALUES (?, ?, ?, 'absent', 0, 'red', 'غياب مسجل تلقائياً', ?)
    `);

    for (const stu of missingStudents) {
      insertStmt.run(tenantId, sessionId, stu.id, userId);
    }

    appendAuditLog(db, {
      tenantId,
      userId,
      username,
      action: 'ATTENDANCE_SWEEP_ABSENT',
      entity: 'attendance_sessions',
      entityId: sessionId,
      details: { markedAbsentCount: missingStudents.length },
    });

    return {
      sessionId,
      markedAbsentCount: missingStudents.length,
      absentStudents: missingStudents,
    };
  });
}
