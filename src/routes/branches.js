import { appendAuditLog } from '../security/audit.js';
import { HttpError, requireAuth, requireModule, requirePermission, requireRole } from '../security/rbac.js';
import { readJsonBody, sendJson } from './http.js';

export async function handleBranchesRoutes({ req, res, db, tenant, subpath }) {
  if (!subpath.startsWith('/branches')) return false;

  const user = requireAuth(req, db, tenant);
  requireModule(tenant, 'branches');

  if (req.method === 'GET' && subpath === '/branches') {
    requirePermission(user, 'branches:read');
    const branches = db.prepare(`
      SELECT b.*,
        (SELECT COUNT(*) FROM students s WHERE s.tenant_id = b.tenant_id AND s.branch_id = b.id AND s.status != 'dropped') AS students_count,
        (SELECT COUNT(*) FROM groups g WHERE g.tenant_id = b.tenant_id AND g.branch_id = b.id) AS groups_count,
        (SELECT COUNT(*) FROM rooms r WHERE r.tenant_id = b.tenant_id AND r.branch_id = b.id) AS rooms_count,
        COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.tenant_id = b.tenant_id AND p.branch_id = b.id), 0) AS total_collected,
        COALESCE((SELECT SUM(i.amount - i.paid_amount) FROM invoices i WHERE i.tenant_id = b.tenant_id AND i.branch_id = b.id AND i.status IN ('unpaid', 'partial')), 0) AS overdue_balance
      FROM branches b
      WHERE b.tenant_id = ?
      ORDER BY b.id ASC
    `).all(tenant.id);

    return sendJson(res, 200, { branches });
  }

  if (req.method === 'POST' && subpath === '/branches') {
    requireRole(user, 'owner', 'admin');
    const body = await readJsonBody(req);
    const name = String(body.name || '').trim();
    const address = String(body.address || '').trim();
    const phone = String(body.phone || '').trim();

    if (!name) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'اسم الفرع مطلوب');
    }

    const info = db.prepare(`
      INSERT INTO branches (tenant_id, name, address, phone)
      VALUES (?, ?, ?, ?)
    `).run(tenant.id, name, address, phone);

    const branch = db.prepare('SELECT * FROM branches WHERE id = ?').get(info.lastInsertRowid);
    appendAuditLog(db, {
      tenantId: tenant.id,
      userId: user.id,
      username: user.username,
      action: 'BRANCH_CREATED',
      entity: 'branches',
      entityId: branch.id,
      details: { name, address },
    });

    return sendJson(res, 201, { branch });
  }

  return false;
}
