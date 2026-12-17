import { withTransaction } from '../db/tx.js';
import { appendAuditLog } from '../security/audit.js';
import { HttpError, requireAuth, requireModule, requirePermission, resolveTenantBranchId } from '../security/rbac.js';
import { parsePositiveInt } from '../security/sanitize.js';
import { assertGroupCapacity } from '../services/scheduling.js';
import { readJsonBody, sendJson } from './http.js';

export async function handleStudentsRoutes({ req, res, db, tenant, subpath }) {
  if (!subpath.startsWith('/students')) return false;

  const user = requireAuth(req, db, tenant);
  requireModule(tenant, 'students');

  if (req.method === 'GET' && subpath === '/students') {
    requirePermission(user, 'students:read');
    const url = new URL(req.url, 'http://localhost');
    const search = String(url.searchParams.get('search') || '').trim();
    const status = String(url.searchParams.get('status') || 'all').trim();
    const groupIdParam = url.searchParams.get('groupId');
    const branchIdParam = url.searchParams.get('branchId');

    let sql = `
      SELECT
        s.*,
        g.name AS group_name,
        b.name AS branch_name,
        COALESCE((
          SELECT SUM(i.amount - i.paid_amount)
          FROM invoices i
          WHERE i.tenant_id = s.tenant_id AND i.student_id = s.id AND i.status IN ('unpaid', 'partial')
        ), 0) AS unpaid_balance,
        (
          SELECT COUNT(*)
          FROM attendance_records ar
          WHERE ar.tenant_id = s.tenant_id AND ar.student_id = s.id AND ar.status = 'absent'
        ) AS prior_absences
      FROM students s
      LEFT JOIN groups g ON g.id = s.group_id
      LEFT JOIN branches b ON b.id = s.branch_id
      WHERE s.tenant_id = ?
    `;
    const params = [tenant.id];

    const branchId = branchIdParam && branchIdParam !== 'all' ? resolveTenantBranchId(db, tenant.id, branchIdParam) : null;
    if (branchId) {
      sql += ' AND s.branch_id = ?';
      params.push(branchId);
    }
    if (groupIdParam && groupIdParam !== 'all') {
      sql += ' AND s.group_id = ?';
      params.push(Number(groupIdParam));
    }
    if (status && status !== 'all') {
      sql += ' AND s.status = ?';
      params.push(status);
    }
    if (search) {
      sql += ' AND (s.full_name LIKE ? OR s.student_code LIKE ? OR s.phone LIKE ? OR s.father_phone LIKE ?)';
      const like = `%${search}%`;
      params.push(like, like, like, like);
    }
    sql += ' ORDER BY s.id DESC';

    const students = db.prepare(sql).all(...params);
    return sendJson(res, 200, { students });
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
    const status = ['active', 'suspended', 'dropped'].includes(body.status) ? body.status : 'active';
    const groupId = parsePositiveInt(body.groupId);

    if (!fullName || !grade || !phone || !fatherPhone || !groupId) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'الاسم والصف والمجموعة وأرقام الموبايل مطلوبة');
    }

    const created = withTransaction(db, () => {
      const capInfo = assertGroupCapacity(db, tenant.id, groupId);
      const branchId = capInfo.group.branch_id;

      let studentCode = String(body.studentCode || '').trim().toUpperCase();
      if (!studentCode) {
        const countRow = db.prepare('SELECT COALESCE(MAX(id), 0) AS m FROM students').get();
        studentCode = `STU-${1001 + Number(countRow?.m || 0)}`;
      }

      const info = db.prepare(`
        INSERT INTO students (tenant_id, branch_id, group_id, student_code, full_name, grade, track, school, phone, father_phone, mother_phone, address, notes, portal_pin, status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        tenant.id,
        branchId,
        groupId,
        studentCode,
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
        details: { studentCode: student.student_code, groupId },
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
    const nextStatus = ['active', 'suspended', 'dropped'].includes(body.status) ? body.status : existing.status;

    const updated = withTransaction(db, () => {
      let branchId = existing.branch_id;
      if (nextGroupId && (Number(nextGroupId) !== Number(existing.group_id) || (existing.status === 'dropped' && nextStatus !== 'dropped'))) {
        const capInfo = assertGroupCapacity(db, tenant.id, nextGroupId, studentId);
        branchId = capInfo.group.branch_id;
      }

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

      // Migrate open/unpaid invoices group reference & branch while preserving all historical financial & academic records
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
    return sendJson(res, 200, {
      student,
      centerName: tenant.brand_name,
      qrPayload: `${tenant.slug}:${student.student_code}`,
      barcodeValue: student.student_code,
    });
  }

  return false;
}
