import { withTransaction } from '../db/tx.js';
import { appendAuditLog } from '../security/audit.js';

export function processSyncBatch(db, { tenantId, user, operations, executeOperation }) {
  const results = [];

  for (const op of operations) {
    const clientOpId = String(op?.clientOpId || '').trim();
    const endpoint = String(op?.path || op?.endpoint || '').trim();
    if (!clientOpId) {
      results.push({
        clientOpId: '',
        status: 'INVALID_OP',
        statusCode: 400,
        data: { error: { code: 'MISSING_CLIENT_OP_ID', message: 'clientOpId مطلوب للمزامنة' } },
      });
      continue;
    }

    const existing = db.prepare(`
      SELECT * FROM sync_operations WHERE tenant_id = ? AND client_op_id = ?
    `).get(tenantId, clientOpId);

    if (existing) {
      let cachedData = null;
      try {
        cachedData = JSON.parse(existing.response_json);
      } catch {
        cachedData = null;
      }
      results.push({
        clientOpId,
        status: 'DUPLICATE_SYNC_OP',
        statusCode: existing.status_code,
        data: cachedData,
      });
      continue;
    }

    const outcome = executeOperation(op);
    if (outcome.statusCode >= 200 && outcome.statusCode < 300) {
      withTransaction(db, () => {
        db.prepare(`
          INSERT OR IGNORE INTO sync_operations (tenant_id, client_op_id, endpoint, status_code, response_json)
          VALUES (?, ?, ?, ?, ?)
        `).run(tenantId, clientOpId, endpoint, outcome.statusCode, JSON.stringify(outcome.data));

        appendAuditLog(db, {
          tenantId,
          userId: user.id,
          username: user.username,
          action: 'OFFLINE_SYNC_OP',
          entity: 'sync_operations',
          entityId: clientOpId,
          details: { endpoint, statusCode: outcome.statusCode },
        });
      });
    }

    results.push({
      clientOpId,
      status: outcome.statusCode >= 200 && outcome.statusCode < 300 ? 'APPLIED' : 'FAILED',
      statusCode: outcome.statusCode,
      data: outcome.data,
    });
  }

  return results;
}
