import crypto from 'node:crypto';
import { Buffer } from 'node:buffer';
import { appendAuditLog } from '../security/audit.js';
import { HttpError } from '../security/rbac.js';
import { exportTenantBackupJson } from '../services/backup.js';
import { provisionTenantCore } from '../services/tenant-provisioning.js';
import { readJsonBody, sendJson } from '../routes/http.js';

export function signInternalHeaders(method, pathname, bodyStr, secret) {
  const ts = String(Math.floor(Date.now() / 1000));
  const payload = `${String(method).toUpperCase()}:${pathname}:${ts}:${bodyStr || ''}`;
  const sig = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  return {
    'X-Internal-Ts': ts,
    'X-Internal-Sig': sig,
  };
}

export function verifyInternalHeaders(headers, method, pathname, bodyStr, secret) {
  const ts = String(headers?.['x-internal-ts'] || '').trim();
  const sig = String(headers?.['x-internal-sig'] || '').trim();
  if (!ts || !sig) return false;

  const tsNum = Number(ts);
  const now = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(tsNum) || Math.abs(now - tsNum) > 120) {
    return false;
  }

  const payload = `${String(method).toUpperCase()}:${pathname}:${ts}:${bodyStr || ''}`;
  const expected = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  try {
    const a = Buffer.from(sig, 'utf8');
    const b = Buffer.from(expected, 'utf8');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

export async function handleInternalRequest({ req, res, db, pathname, secret }) {
  const rawBody = typeof req._rawBody === 'string' ? req._rawBody : '';
  if (!verifyInternalHeaders(req.headers, req.method, pathname, rawBody, secret)) {
    throw new HttpError(403, 'INTERNAL_AUTH_FAILED', 'توقيع الطلب الداخلي غير صالح');
  }

  if (req.method === 'POST' && pathname === '/_internal/tenant/provision') {
    const body = await readJsonBody(req);
    const created = provisionTenantCore(db, body);
    return sendJson(res, 201, { tenant: created.tenant, user: created.user });
  }

  if (req.method === 'PATCH' && pathname === '/_internal/tenant/sync') {
    const body = await readJsonBody(req);
    const slug = String(body.slug || '').trim().toLowerCase();
    const existing = db.prepare('SELECT * FROM tenants WHERE slug = ?').get(slug);
    if (!existing) {
      return sendJson(res, 404, { error: { code: 'TENANT_NOT_FOUND', message: 'المساحة غير موجودة في الحاوية' } });
    }

    const allowedFields = [
      'brand_name',
      'subject',
      'whatsapp',
      'primary_color',
      'accent_color',
      'plan',
      'subscription_status',
      'monthly_price_egp',
      'subscription_expires_at',
      'admin_notes',
      'module_overrides',
    ];
    const updates = [];
    const params = [];
    for (const field of allowedFields) {
      if (Object.prototype.hasOwnProperty.call(body, field)) {
        updates.push(`${field} = ?`);
        params.push(body[field]);
      }
    }
    if (updates.length > 0) {
      params.push(existing.id);
      db.prepare(`UPDATE tenants SET ${updates.join(', ')} WHERE id = ?`).run(...params);
    }

    const updated = db.prepare('SELECT * FROM tenants WHERE id = ?').get(existing.id);
    return sendJson(res, 200, { ok: true, tenant: updated });
  }

  if (req.method === 'GET' && pathname === '/_internal/tenant/stats') {
    const tenant = db.prepare('SELECT id, slug FROM tenants ORDER BY id ASC LIMIT 1').get();
    if (!tenant) {
      return sendJson(res, 200, {
        studentsCount: 0,
        branchesCount: 0,
        usersCount: 0,
        receiptsCount: 0,
      });
    }

    const studentsCount = Number(db.prepare('SELECT COUNT(*) AS c FROM students WHERE tenant_id = ?').get(tenant.id)?.c || 0);
    const branchesCount = Number(db.prepare('SELECT COUNT(*) AS c FROM branches WHERE tenant_id = ?').get(tenant.id)?.c || 0);
    const usersCount = Number(db.prepare('SELECT COUNT(*) AS c FROM users WHERE tenant_id = ?').get(tenant.id)?.c || 0);
    const receiptsCount = Number(db.prepare('SELECT COUNT(*) AS c FROM payments WHERE tenant_id = ?').get(tenant.id)?.c || 0);
    const owner = db.prepare(`
      SELECT full_name, username FROM users
      WHERE tenant_id = ? AND role IN ('owner', 'admin')
      ORDER BY CASE WHEN role = 'owner' THEN 0 ELSE 1 END, id ASC LIMIT 1
    `).get(tenant.id);

    return sendJson(res, 200, {
      studentsCount,
      branchesCount,
      usersCount,
      receiptsCount,
      ownerName: owner?.full_name || '',
      ownerUsername: owner?.username || '',
    });
  }

  if (req.method === 'POST' && pathname === '/_internal/tenant/impersonate') {
    const body = await readJsonBody(req);
    const slug = String(body.slug || '').trim().toLowerCase();
    const adminUsername = String(body.adminUsername || 'superadmin').trim();
    const tenant = db.prepare('SELECT * FROM tenants WHERE slug = ?').get(slug);
    if (!tenant) {
      throw new HttpError(404, 'TENANT_NOT_FOUND', 'المساحة التعليمية غير موجودة');
    }
    const owner = db.prepare(`
      SELECT id, tenant_id, branch_id, full_name, username, role, token_version
      FROM users
      WHERE tenant_id = ? AND is_active = 1
      ORDER BY CASE WHEN role = 'owner' THEN 0 WHEN role = 'admin' THEN 1 ELSE 2 END, id ASC
      LIMIT 1
    `).get(tenant.id);
    if (!owner) {
      throw new HttpError(404, 'OWNER_NOT_FOUND', 'لا يوجد حساب مدير نشط لهذا السنتر');
    }

    appendAuditLog(db, {
      tenantId: tenant.id,
      userId: owner.id,
      username: adminUsername,
      action: 'TENANT_IMPERSONATED',
      entity: 'tenants',
      entityId: tenant.id,
      details: { ownerUsername: owner.username, by: adminUsername },
    });

    return sendJson(res, 200, { tenantId: tenant.id, user: owner });
  }

  if (req.method === 'DELETE' && pathname === '/_internal/tenant/delete') {
    const body = await readJsonBody(req);
    const slug = String(body.slug || '').trim().toLowerCase();
    db.prepare('DELETE FROM tenants WHERE slug = ?').run(slug);
    return sendJson(res, 200, { deleted: true, slug });
  }

  if (req.method === 'GET' && pathname === '/_internal/primary/tenant-meta') {
    const reqUrl = new URL(req.url || pathname, 'https://internal.centerpro.local');
    const slug = String(reqUrl.searchParams.get('slug') || '').trim().toLowerCase();
    if (!slug) {
      return sendJson(res, 404, { error: { code: 'TENANT_NOT_FOUND', message: 'المساحة التعليمية غير موجودة' } });
    }
    const tenant = db.prepare('SELECT * FROM tenants WHERE slug = ?').get(slug);
    if (!tenant) {
      return sendJson(res, 404, { error: { code: 'TENANT_NOT_FOUND', message: 'المساحة التعليمية غير موجودة' } });
    }

    const isDemo = Number(tenant.is_demo) === 1;
    let snapshot = null;
    let branches = [];
    let users = [];

    if (!isDemo) {
      snapshot = exportTenantBackupJson(db, tenant.id);
      branches = snapshot.tables.branches || [];
      users = (snapshot.tables.users || []).map(({ password_hash: _ph, ...safe }) => safe);
    } else {
      branches = db.prepare('SELECT * FROM branches WHERE tenant_id = ? ORDER BY id ASC').all(tenant.id);
      users = db
        .prepare('SELECT id, tenant_id, branch_id, full_name, username, role, is_active FROM users WHERE tenant_id = ? ORDER BY id ASC')
        .all(tenant.id);
    }

    return sendJson(res, 200, {
      id: tenant.id,
      tenant,
      isDemo,
      branches,
      users,
      snapshot,
    });
  }

  if (req.method === 'PATCH' && pathname === '/_internal/primary/sync-tenant') {
    const body = await readJsonBody(req);
    const slug = String(body.slug || '').trim().toLowerCase();
    if (slug) {
      db.prepare('UPDATE tenants SET plan = COALESCE(?, plan), module_overrides = COALESCE(?, module_overrides) WHERE slug = ?')
        .run(body.plan ?? null, body.module_overrides ?? null, slug);
    }
    return sendJson(res, 200, { ok: true });
  }

  return false;
}

export function createDoInternalRpc(env, secret) {
  async function callStub(doName, shardHeader, method, pathname, body = null) {
    const id = env.CENTERPRO_DB.idFromName(doName);
    const stub = env.CENTERPRO_DB.get(id);
    const bodyStr = body !== null && body !== undefined ? JSON.stringify(body) : '';
    const signPath = new URL(pathname, 'https://internal.centerpro.local').pathname;
    const sigHeaders = signInternalHeaders(method, signPath, bodyStr, secret);
    const reqInit = {
      method,
      headers: {
        ...sigHeaders,
        'X-CenterPro-Shard': shardHeader,
        ...(bodyStr ? { 'Content-Type': 'application/json; charset=utf-8' } : {}),
      },
      ...(method !== 'GET' && method !== 'HEAD' ? { body: bodyStr } : {}),
    };
    const resp = await stub.fetch(new Request(`https://internal.centerpro.local${pathname}`, reqInit));
    const ct = resp.headers.get('content-type') || '';
    const data = ct.includes('application/json') ? await resp.json() : null;
    if (!resp.ok) {
      const errObj = data?.error || {};
      throw new HttpError(resp.status, errObj.code || 'INTERNAL_RPC_ERROR', errObj.message || 'فشل الاتصال الداخلي بالحاوية');
    }
    return data;
  }

  return {
    provisionTenant(slug, payload) {
      return callStub(`tenant:${slug}`, `tenant:${slug}`, 'POST', '/_internal/tenant/provision', payload);
    },
    syncTenant(slug, patch) {
      return callStub(`tenant:${slug}`, `tenant:${slug}`, 'PATCH', '/_internal/tenant/sync', { slug, ...patch });
    },
    getTenantStats(slug) {
      return callStub(`tenant:${slug}`, `tenant:${slug}`, 'GET', '/_internal/tenant/stats');
    },
    impersonateTenant(slug, adminUsername) {
      return callStub(`tenant:${slug}`, `tenant:${slug}`, 'POST', '/_internal/tenant/impersonate', { slug, adminUsername });
    },
    deleteTenant(slug) {
      return callStub(`tenant:${slug}`, `tenant:${slug}`, 'DELETE', '/_internal/tenant/delete', { slug });
    },
    syncTenantToPrimary(slug, patch) {
      return callStub('primary', 'primary', 'PATCH', '/_internal/primary/sync-tenant', { slug, ...patch });
    },
    getPrimaryTenantMeta(slug) {
      const normalized = String(slug || '').trim().toLowerCase();
      return callStub('primary', 'primary', 'GET', `/_internal/primary/tenant-meta?slug=${encodeURIComponent(normalized)}`);
    },
  };
}
