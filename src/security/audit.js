export function appendAuditLog(db, { tenantId, userId = null, username = 'system', action, entity, entityId = '', details = {} }) {
  db.prepare(`
    INSERT INTO audit_logs (tenant_id, user_id, username, action, entity, entity_id, details_json)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    tenantId,
    userId,
    String(username || 'system'),
    String(action),
    String(entity),
    String(entityId ?? ''),
    JSON.stringify(details || {})
  );
}
