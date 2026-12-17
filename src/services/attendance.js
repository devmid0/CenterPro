import { withTransaction } from '../db/tx.js';
import { appendAuditLog } from '../security/audit.js';
import { HttpError } from '../security/rbac.js';

export function getStudentAlertState(db, tenantId, studentId) {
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

  const absenceRow = db.prepare(`
    SELECT COUNT(*) AS absence_count
    FROM attendance_records
    WHERE tenant_id = ? AND student_id = ? AND status = 'absent'
  `).get(tenantId, studentId);

  const overdueBalance = Number(overdueRow?.overdue_balance || 0);
  const unpaidBalance = Number(unpaidAnyRow?.unpaid_balance || 0);
  const priorAbsences = Number(absenceRow?.absence_count || 0);

  const reasons = [];
  if (overdueBalance > 0) {
    reasons.push(`متأخرات مالية مستحقة ${overdueBalance.toFixed(0)} ج.م`);
  }
  if (priorAbsences > 0) {
    reasons.push(`لديه ${priorAbsences} حصة غياب غير معوّضة`);
  }

  return {
    alertLevel: reasons.length > 0 ? 'red' : 'green',
    alertReason: reasons.length > 0 ? reasons.join(' + ') : 'سداد ساري وانتظام ممتاز',
    overdueBalance,
    unpaidBalance,
    priorAbsences,
  };
}

export function scanStudentAttendance(db, {
  tenantId,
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

  const student = db.prepare(`
    SELECT s.*, g.name AS group_name
    FROM students s
    LEFT JOIN groups g ON g.id = s.group_id
    WHERE s.tenant_id = ? AND (UPPER(s.student_code) = UPPER(?) OR CAST(s.id AS TEXT) = ?)
  `).get(tenantId, rawId, rawId);

  if (!student) {
    throw new HttpError(404, 'STUDENT_NOT_FOUND', `لم يتم العثور على طالب بالكود: ${rawId}`);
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
      SELECT id FROM attendance_records WHERE tenant_id = ? AND session_id = ? AND student_id = ?
    `).get(tenantId, sessionId, student.id);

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
      SELECT ar.*, s.student_code, s.full_name, s.phone, s.father_phone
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
        sessionId,
        alertLevel: alertState.alertLevel,
        compensatedCleared,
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
      WHERE s.tenant_id = ? AND s.group_id = ? AND s.status = 'active'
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
