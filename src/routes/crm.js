import { appendAuditLog } from '../security/audit.js';
import { HttpError, requireAuth, requireModule, requirePermission } from '../security/rbac.js';
import { parsePositiveInt } from '../security/sanitize.js';
import { readJsonBody, sendJson } from './http.js';

function normalizeEgyptWaPhone(raw) {
  const digits = String(raw || '').replace(/\D+/g, '');
  if (!digits) return '';
  if (digits.startsWith('20')) return digits;
  if (digits.startsWith('0')) return `2${digits}`;
  return `20${digits}`;
}

export async function handleCrmRoutes({ req, res, db, tenant, subpath }) {
  if (!subpath.startsWith('/crm')) return false;

  const user = requireAuth(req, db, tenant);
  requireModule(tenant, 'crm');

  if (req.method === 'GET' && subpath === '/crm/overview') {
    requirePermission(user, 'crm:read');
    const templates = db.prepare('SELECT * FROM crm_templates WHERE tenant_id = ? ORDER BY id ASC').all(tenant.id);
    const tickets = db.prepare(`
      SELECT ct.*, s.full_name AS student_name, s.student_code, s.father_phone
      FROM crm_tickets ct
      JOIN students s ON s.id = ct.student_id
      WHERE ct.tenant_id = ?
      ORDER BY ct.id DESC
    `).all(tenant.id);
    const groups = db.prepare('SELECT id, name, grade FROM groups WHERE tenant_id = ? ORDER BY id ASC').all(tenant.id);

    return sendJson(res, 200, { templates, tickets, groups });
  }

  if (req.method === 'POST' && subpath === '/crm/broadcast') {
    requirePermission(user, 'crm:write');
    const body = await readJsonBody(req);
    const groupId = parsePositiveInt(body.groupId);
    const messageBody = String(body.messageBody || '').trim();
    if (!groupId || !messageBody) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'المجموعة ونص الرسالة مطلوبان');
    }

    const group = db.prepare('SELECT * FROM groups WHERE id = ? AND tenant_id = ?').get(groupId, tenant.id);
    if (!group) throw new HttpError(404, 'GROUP_NOT_FOUND', 'المجموعة غير موجودة');

    const students = db.prepare(`
      SELECT id, student_code, full_name, father_phone, phone
      FROM students
      WHERE tenant_id = ? AND group_id = ? AND status = 'active'
    `).all(tenant.id, groupId);

    const links = students.map((stu) => {
      const text = messageBody
        .replace(/\{student_name\}/g, stu.full_name)
        .replace(/\{group_name\}/g, group.name);
      const waPhone = normalizeEgyptWaPhone(stu.father_phone || stu.phone);
      return {
        studentId: stu.id,
        studentCode: stu.student_code,
        studentName: stu.full_name,
        phone: stu.father_phone || stu.phone,
        message: text,
        waUrl: `https://wa.me/${waPhone}?text=${encodeURIComponent(text)}`,
      };
    });

    appendAuditLog(db, {
      tenantId: tenant.id,
      userId: user.id,
      username: user.username,
      action: 'CRM_BROADCAST_PREPARED',
      entity: 'groups',
      entityId: groupId,
      details: { recipientCount: links.length },
    });

    return sendJson(res, 200, { links });
  }

  if (req.method === 'POST' && subpath === '/crm/tickets') {
    requirePermission(user, 'crm:write');
    const body = await readJsonBody(req);
    const studentId = parsePositiveInt(body.studentId);
    const subject = String(body.subject || '').trim();
    const priority = ['low', 'medium', 'high'].includes(body.priority) ? body.priority : 'medium';
    if (!studentId || !subject) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'الطالب وموضوع التذكرة مطلوبان');
    }
    const stu = db.prepare('SELECT id FROM students WHERE id = ? AND tenant_id = ?').get(studentId, tenant.id);
    if (!stu) throw new HttpError(404, 'STUDENT_NOT_FOUND', 'الطالب غير موجود');

    const info = db.prepare(`
      INSERT INTO crm_tickets (tenant_id, student_id, subject, priority, status, notes, assigned_to)
      VALUES (?, ?, ?, ?, 'open', ?, ?)
    `).run(tenant.id, studentId, subject, priority, String(body.notes || '').trim(), user.id);

    const ticket = db.prepare('SELECT * FROM crm_tickets WHERE id = ?').get(info.lastInsertRowid);
    return sendJson(res, 201, { ticket });
  }

  const ticketMatch = /^\/crm\/tickets\/(\d+)$/.exec(subpath);
  if (req.method === 'PUT' && ticketMatch) {
    requirePermission(user, 'crm:write');
    const ticketId = Number(ticketMatch[1]);
    const body = await readJsonBody(req);
    const status = ['open', 'in_progress', 'resolved'].includes(body.status) ? body.status : 'resolved';
    const existing = db.prepare('SELECT id FROM crm_tickets WHERE id = ? AND tenant_id = ?').get(ticketId, tenant.id);
    if (!existing) throw new HttpError(404, 'TICKET_NOT_FOUND', 'التذكرة غير موجودة');

    db.prepare('UPDATE crm_tickets SET status = ? WHERE id = ? AND tenant_id = ?').run(status, ticketId, tenant.id);
    const ticket = db.prepare('SELECT * FROM crm_tickets WHERE id = ?').get(ticketId);
    return sendJson(res, 200, { ticket });
  }

  return false;
}
