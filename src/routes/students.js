import { withTransaction } from '../db/tx.js';
import { appendAuditLog } from '../security/audit.js';
import { HttpError, requireAuth, requireModule, requirePermission, resolveTenantBranchId } from '../security/rbac.js';
import { parsePositiveInt } from '../security/sanitize.js';
import { allocatePermanentBarcode, allocateStudentCode } from '../services/cards.js';
import { assertGroupCapacity } from '../services/scheduling.js';
import { readJsonBody, sendJson } from './http.js';

const VALID_STUDENT_STATUSES = new Set(['active', 'exempt', 'suspended', 'dropped']);

export async function handleStudentsRoutes({ req, res, db, tenant, subpath }) {
  if (!subpath.startsWith('/students')) return false;

  const user = requireAuth(req, db, tenant);
  requireModule(tenant, 'students');

  if (req.method === 'GET' && subpath === '/students') {
    requirePermission(user, 'students:read');
    const url = new URL(req.url, 'http://localhost');
    const search = String(url.searchParams.get('search') || '').trim();
    const status = String(url.searchParams.get('status') || 'all').trim();
    const paymentStatus = String(url.searchParams.get('paymentStatus') || 'all').trim();
    const cardStatus = String(url.searchParams.get('cardStatus') || 'all').trim();
    const groupIdParam = url.searchParams.get('groupId');
    const branchIdParam = url.searchParams.get('branchId');

    const pageRaw = parsePositiveInt(url.searchParams.get('page')) || 1;
    const limitParam = String(url.searchParams.get('limit') || '50').trim().toLowerCase();
    const isAll = limitParam === 'all';
    const limit = isAll ? 5000 : Math.min(200, Math.max(1, parsePositiveInt(limitParam) || 50));

    let whereSql = 'WHERE s.tenant_id = ?';
    const params = [tenant.id];

    const branchId = branchIdParam && branchIdParam !== 'all' ? resolveTenantBranchId(db, tenant.id, branchIdParam) : null;
    if (branchId) {
      whereSql += ' AND s.branch_id = ?';
      params.push(branchId);
    }
    if (groupIdParam && groupIdParam !== 'all') {
      whereSql += ' AND s.group_id = ?';
      params.push(Number(groupIdParam));
    }
    if (status && status !== 'all' && VALID_STUDENT_STATUSES.has(status)) {
      whereSql += ' AND s.status = ?';
      params.push(status);
    }
    if (cardStatus && cardStatus !== 'all' && ['unpaid', 'queued', 'printed'].includes(cardStatus)) {
      whereSql += ' AND s.card_status = ?';
      params.push(cardStatus);
    }
    if (search) {
      whereSql += ' AND (s.full_name LIKE ? OR s.student_code LIKE ? OR s.permanent_barcode LIKE ? OR s.phone LIKE ? OR s.father_phone LIKE ?)';
      const like = `%${search}%`;
      params.push(like, like, like, like, like);
    }

    const unpaidExpr = `
      CASE WHEN s.status = 'exempt' THEN 0 ELSE COALESCE((
        SELECT SUM(i.amount - i.paid_amount)
        FROM invoices i
        WHERE i.tenant_id = s.tenant_id AND i.student_id = s.id AND i.status IN ('unpaid', 'partial')
      ), 0) END
    `;

    if (paymentStatus === 'exempt') {
      whereSql += " AND s.status = 'exempt'";
    } else if (paymentStatus === 'unpaid') {
      whereSql += ` AND s.status != 'exempt' AND (${unpaidExpr}) > 0`;
    } else if (paymentStatus === 'paid') {
      whereSql += ` AND s.status != 'exempt' AND (${unpaidExpr}) <= 0`;
    }

    const totalRow = db.prepare(`SELECT COUNT(*) AS cnt FROM students s ${whereSql}`).get(...params);
    const total = Number(totalRow?.cnt || 0);
    const totalPages = isAll ? 1 : Math.max(1, Math.ceil(total / limit));
    const page = isAll ? 1 : Math.min(pageRaw, totalPages);
    const offset = isAll ? 0 : (page - 1) * limit;

    const sql = `
      SELECT
        s.*,
        g.name AS group_name,
        b.name AS branch_name,
        ${unpaidExpr} AS unpaid_balance,
        (
          SELECT COUNT(*)
          FROM attendance_records ar
          WHERE ar.tenant_id = s.tenant_id AND ar.student_id = s.id AND ar.status = 'absent'
        ) AS prior_absences
      FROM students s
      LEFT JOIN groups g ON g.id = s.group_id
      LEFT JOIN branches b ON b.id = s.branch_id
      ${whereSql}
      ORDER BY s.id DESC
      LIMIT ? OFFSET ?
    `;

    const students = db.prepare(sql).all(...params, limit, offset);

    const summaryScope = branchId ? 'AND s.branch_id = ?' : '';
    const summaryParams = branchId ? [tenant.id, branchId] : [tenant.id];
    const summaryRow = db.prepare(`
      SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN s.status = 'active' THEN 1 ELSE 0 END) AS active,
        SUM(CASE WHEN s.status = 'exempt' THEN 1 ELSE 0 END) AS exempt,
        SUM(CASE WHEN s.card_status = 'queued' THEN 1 ELSE 0 END) AS queued_cards,
        SUM(CASE WHEN s.card_status = 'printed' THEN 1 ELSE 0 END) AS printed_cards,
        SUM(CASE WHEN s.status != 'exempt' AND EXISTS (
          SELECT 1 FROM invoices i
          WHERE i.tenant_id = s.tenant_id AND i.student_id = s.id AND i.status IN ('unpaid', 'partial') AND (i.amount - i.paid_amount) > 0
        ) THEN 1 ELSE 0 END) AS unpaid_count
      FROM students s
      WHERE s.tenant_id = ? ${summaryScope}
    `).get(...summaryParams);

    return sendJson(res, 200, {
      students,
      pagination: {
        page,
        limit: isAll ? total : limit,
        total,
        totalPages,
      },
      summary: {
        total: Number(summaryRow?.total || 0),
        active: Number(summaryRow?.active || 0),
        exempt: Number(summaryRow?.exempt || 0),
        unpaidCount: Number(summaryRow?.unpaid_count || 0),
        queuedCards: Number(summaryRow?.queued_cards || 0),
        printedCards: Number(summaryRow?.printed_cards || 0),
      },
    });
  }

  if (req.method === 'POST' && subpath === '/students') {
    requirePermission(user, 'students:write');
    const body = await readJsonBody(req);
    const fullName = String(body.fullName || '').trim();
    const grade = String(body.grade || '').trim();
    const track = String(body.track || 'عام').trim();
    const school = String(body.school || '').trim();
    const phone = String(body.phone || '').trim();
    const fatherPhone = String(body.fatherPhone || '').trim();
    const motherPhone = String(body.motherPhone || '').trim();
    const address = String(body.address || '').trim();
    const notes = String(body.notes || '').trim();
    const status = VALID_STUDENT_STATUSES.has(body.status) ? body.status : 'active';
    const groupId = parsePositiveInt(body.groupId);

    if (!fullName || !grade || !phone || !fatherPhone || !groupId) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'الاسم والصف والمجموعة وأرقام الموبايل مطلوبة');
    }

    const created = withTransaction(db, () => {
      const capInfo = assertGroupCapacity(db, tenant.id, groupId);
      const branchId = capInfo.group.branch_id;

      let studentCode = String(body.studentCode || '').trim().toUpperCase();
      if (!studentCode) {
        studentCode = allocateStudentCode(db, tenant.id);
      }
      // Server-generated immutable permanent barcode (never accept client permanentBarcode or cardStatus)
      const permanentBarcode = allocatePermanentBarcode(db, tenant.id);

      const info = db.prepare(`
        INSERT INTO students (
          tenant_id, branch_id, group_id, student_code, permanent_barcode,
          full_name, grade, track, school, phone, father_phone, mother_phone,
          address, notes, portal_pin, status, card_fee_paid, card_status, card_print_count
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'unpaid', 0)
      `).run(
        tenant.id,
        branchId,
        groupId,
        studentCode,
        permanentBarcode,
        fullName,
        grade,
        track,
        school,
        phone,
        fatherPhone,
        motherPhone,
        address,
        notes,
        String(body.portalPin || '1234').trim(),
        status
      );

      const student = db.prepare(`
        SELECT s.*, g.name AS group_name, b.name AS branch_name
        FROM students s
        LEFT JOIN groups g ON g.id = s.group_id
        LEFT JOIN branches b ON b.id = s.branch_id
        WHERE s.id = ? AND s.tenant_id = ?
      `).get(info.lastInsertRowid, tenant.id);

      appendAuditLog(db, {
        tenantId: tenant.id,
        userId: user.id,
        username: user.username,
        action: 'STUDENT_CREATED',
        entity: 'students',
        entityId: student.id,
        details: { studentCode: student.student_code, permanentBarcode, groupId, status },
      });

      return student;
    });

    return sendJson(res, 201, { student: created });
  }

  const idMatch = /^\/students\/(\d+)$/.exec(subpath);
  if (req.method === 'PUT' && idMatch) {
    requirePermission(user, 'students:write');
    const studentId = Number(idMatch[1]);
    const existing = db.prepare('SELECT * FROM students WHERE id = ? AND tenant_id = ?').get(studentId, tenant.id);
    if (!existing) {
      throw new HttpError(404, 'STUDENT_NOT_FOUND', 'الطالب غير موجود');
    }

    const body = await readJsonBody(req);
    const nextGroupId = body.groupId !== undefined ? parsePositiveInt(body.groupId) : existing.group_id;
    const nextStatus = VALID_STUDENT_STATUSES.has(body.status) ? body.status : existing.status;

    const updated = withTransaction(db, () => {
      let branchId = existing.branch_id;
      if (nextGroupId && (Number(nextGroupId) !== Number(existing.group_id) || (existing.status === 'dropped' && nextStatus !== 'dropped'))) {
        const capInfo = assertGroupCapacity(db, tenant.id, nextGroupId, studentId);
        branchId = capInfo.group.branch_id;
      }

      // permanent_barcode is immutable and never updated here
      db.prepare(`
        UPDATE students
        SET full_name = ?, grade = ?, track = ?, school = ?, group_id = ?, branch_id = ?, phone = ?, father_phone = ?, mother_phone = ?, address = ?, notes = ?, status = ?
        WHERE id = ? AND tenant_id = ?
      `).run(
        String(body.fullName ?? existing.full_name).trim(),
        String(body.grade ?? existing.grade).trim(),
        String(body.track ?? existing.track).trim(),
        String(body.school ?? existing.school).trim(),
        nextGroupId,
        branchId,
        String(body.phone ?? existing.phone).trim(),
        String(body.fatherPhone ?? existing.father_phone).trim(),
        String(body.motherPhone ?? existing.mother_phone).trim(),
        String(body.address ?? existing.address).trim(),
        String(body.notes ?? existing.notes).trim(),
        nextStatus,
        studentId,
        tenant.id
      );

      appendAuditLog(db, {
        tenantId: tenant.id,
        userId: user.id,
        username: user.username,
        action: 'STUDENT_UPDATED',
        entity: 'students',
        entityId: studentId,
        details: { groupId: nextGroupId, status: nextStatus },
      });

      return db.prepare(`
        SELECT s.*, g.name AS group_name, b.name AS branch_name
        FROM students s
        LEFT JOIN groups g ON g.id = s.group_id
        LEFT JOIN branches b ON b.id = s.branch_id
        WHERE s.id = ? AND s.tenant_id = ?
      `).get(studentId, tenant.id);
    });

    return sendJson(res, 200, { student: updated });
  }

  const transferMatch = /^\/students\/(\d+)\/transfer$/.exec(subpath);
  if (req.method === 'POST' && transferMatch) {
    requirePermission(user, 'students:write');
    const studentId = Number(transferMatch[1]);
    const body = await readJsonBody(req);
    const toGroupId = parsePositiveInt(body.toGroupId);
    const reason = String(body.reason || '').trim();
    if (!toGroupId) {
      throw new HttpError(400, 'INVALID_GROUP', 'يرجى تحديد المجموعة الجديدة');
    }

    const result = withTransaction(db, () => {
      const student = db.prepare('SELECT * FROM students WHERE id = ? AND tenant_id = ?').get(studentId, tenant.id);
      if (!student) {
        throw new HttpError(404, 'STUDENT_NOT_FOUND', 'الطالب غير موجود');
      }
      if (Number(student.group_id) === toGroupId) {
        throw new HttpError(400, 'SAME_GROUP', 'الطالب مسجل بالفعل في هذه المجموعة');
      }

      const capInfo = assertGroupCapacity(db, tenant.id, toGroupId, student.id);
      const fromGroupId = student.group_id;

      db.prepare(`
        UPDATE students SET group_id = ?, branch_id = ? WHERE id = ? AND tenant_id = ?
      `).run(toGroupId, capInfo.group.branch_id, student.id, tenant.id);

      db.prepare(`
        UPDATE invoices SET group_id = ?, branch_id = ?
        WHERE tenant_id = ? AND student_id = ? AND status IN ('unpaid', 'partial')
      `).run(toGroupId, capInfo.group.branch_id, tenant.id, student.id);

      const trInfo = db.prepare(`
        INSERT INTO student_transfers (tenant_id, student_id, from_group_id, to_group_id, reason, transferred_by)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(tenant.id, student.id, fromGroupId, toGroupId, reason, user.id);

      appendAuditLog(db, {
        tenantId: tenant.id,
        userId: user.id,
        username: user.username,
        action: 'STUDENT_TRANSFERRED',
        entity: 'students',
        entityId: student.id,
        details: { fromGroupId, toGroupId, reason },
      });

      const updatedStudent = db.prepare(`
        SELECT s.*, g.name AS group_name, b.name AS branch_name
        FROM students s
        LEFT JOIN groups g ON g.id = s.group_id
        LEFT JOIN branches b ON b.id = s.branch_id
        WHERE s.id = ? AND s.tenant_id = ?
      `).get(student.id, tenant.id);

      const transfer = db.prepare('SELECT * FROM student_transfers WHERE id = ?').get(trInfo.lastInsertRowid);
      return { student: updatedStudent, transfer };
    });

    return sendJson(res, 200, result);
  }

  const revokePortalMatch = /^\/students\/(\d+)\/revoke-portal$/.exec(subpath);
  if (req.method === 'POST' && revokePortalMatch) {
    requirePermission(user, 'students:write');
    const studentId = Number(revokePortalMatch[1]);
    const existing = db.prepare('SELECT id, student_code, portal_pin, token_version FROM students WHERE id = ? AND tenant_id = ?').get(studentId, tenant.id);
    if (!existing) {
      throw new HttpError(404, 'STUDENT_NOT_FOUND', 'الطالب غير موجود');
    }

    const body = await readJsonBody(req);
    const hasNewPin = body.newPin !== undefined && body.newPin !== null && String(body.newPin).trim() !== '';
    const newPin = hasNewPin ? String(body.newPin).trim() : null;
    if (hasNewPin && newPin.length < 4) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'الرمز السري الجديد PIN يجب أن يكون 4 أحرف/أرقام على الأقل');
    }

    if (newPin) {
      db.prepare('UPDATE students SET portal_pin = ?, token_version = token_version + 1 WHERE id = ? AND tenant_id = ?')
        .run(newPin, studentId, tenant.id);
    } else {
      db.prepare('UPDATE students SET token_version = token_version + 1 WHERE id = ? AND tenant_id = ?')
        .run(studentId, tenant.id);
    }

    const updated = db.prepare('SELECT token_version FROM students WHERE id = ?').get(studentId);
    appendAuditLog(db, {
      tenantId: tenant.id,
      userId: user.id,
      username: user.username,
      action: 'PORTAL_SESSION_REVOKED',
      entity: 'students',
      entityId: studentId,
      details: { studentCode: existing.student_code, pinChanged: Boolean(newPin) },
    });

    return sendJson(res, 200, {
      ok: true,
      studentId,
      tokenVersion: Number(updated?.token_version || 1),
    });
  }

  const cardMatch = /^\/students\/(\d+)\/card$/.exec(subpath);
  if (req.method === 'GET' && cardMatch) {
    requirePermission(user, 'students:read');
    const studentId = Number(cardMatch[1]);
    const student = db.prepare(`
      SELECT s.*, g.name AS group_name, b.name AS branch_name
      FROM students s
      LEFT JOIN groups g ON g.id = s.group_id
      LEFT JOIN branches b ON b.id = s.branch_id
      WHERE s.id = ? AND s.tenant_id = ?
    `).get(studentId, tenant.id);
    if (!student) {
      throw new HttpError(404, 'STUDENT_NOT_FOUND', 'الطالب غير موجود');
    }
    const barcodeVal = student.permanent_barcode || student.student_code;
    return sendJson(res, 200, {
      student,
      centerName: tenant.brand_name,
      permanentBarcode: barcodeVal,
      qrPayload: `${tenant.slug}:${barcodeVal}`,
      barcodeValue: barcodeVal,
    });
  }

  return false;
}
