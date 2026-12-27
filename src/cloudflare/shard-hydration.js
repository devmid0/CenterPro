import { seedSingleTenant } from '../db/seed.js';
import { withTransaction } from '../db/tx.js';
import { restoreTenantBackupJson } from '../services/backup.js';

export const DEMO_SLUGS = new Set(['mr-ahmed', 'dr-sara', 'altafawok']);

function syncTenantMetadata(db, tenantId, meta) {
  db.prepare(`
    UPDATE tenants
    SET brand_name = ?, subject = ?, whatsapp = ?, primary_color = ?, accent_color = ?,
        plan = ?, module_overrides = ?, subscription_status = ?, monthly_price_egp = ?,
        subscription_expires_at = ?, admin_notes = ?
    WHERE id = ?
  `).run(
    meta.brand_name,
    meta.subject || '',
    meta.whatsapp || '',
    meta.primary_color || '#0f766e',
    meta.accent_color || '#d97706',
    meta.plan || 'pro',
    meta.module_overrides || '{}',
    meta.subscription_status || 'active',
    meta.monthly_price_egp ?? null,
    meta.subscription_expires_at ?? null,
    meta.admin_notes || '',
    tenantId
  );
}

export async function hydrateTenantShardFromPrimary({
  db,
  slug,
  internalRpc,
  demoSlugs = DEMO_SLUGS,
}) {
  const normalizedSlug = String(slug || '').trim().toLowerCase();
  const existingCount = Number(db.prepare('SELECT COUNT(*) AS c FROM tenants').get()?.c || 0);
  if (existingCount > 0) {
    return { hydrated: false, reason: 'ALREADY_POPULATED' };
  }

  if (!normalizedSlug || !internalRpc?.getPrimaryTenantMeta) {
    return { hydrated: false, reason: 'NO_INTERNAL_RPC' };
  }

  let primaryMeta;
  try {
    primaryMeta = await internalRpc.getPrimaryTenantMeta(normalizedSlug);
  } catch (err) {
    if (err?.status === 404 || err?.code === 'TENANT_NOT_FOUND') {
      return { hydrated: false, reason: 'NOT_FOUND_IN_PRIMARY' };
    }
    throw err;
  }

  const t = primaryMeta?.tenant;
  if (!t) {
    return { hydrated: false, reason: 'NOT_FOUND_IN_PRIMARY' };
  }

  const canonicalId = Number(primaryMeta.id ?? t.id);

  if (demoSlugs.has(normalizedSlug)) {
    const seededId = seedSingleTenant(db, normalizedSlug, canonicalId);
    if (seededId) {
      syncTenantMetadata(db, seededId, t);
    }
    return { hydrated: true, mode: 'demo-seed', tenantId: seededId || canonicalId };
  }

  withTransaction(db, () => {
    db.prepare(`
      INSERT INTO tenants (
        id, slug, brand_name, subject, whatsapp, primary_color, accent_color,
        plan, module_overrides, is_demo, subscription_status, monthly_price_egp,
        subscription_expires_at, admin_notes, created_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, datetime('now')))
    `).run(
      canonicalId,
      t.slug,
      t.brand_name,
      t.subject || '',
      t.whatsapp || '',
      t.primary_color || '#0f766e',
      t.accent_color || '#d97706',
      t.plan || 'pro',
      t.module_overrides || '{}',
      Number(t.is_demo || 0),
      t.subscription_status || 'active',
      t.monthly_price_egp ?? null,
      t.subscription_expires_at ?? null,
      t.admin_notes || '',
      t.created_at || null
    );

    if (primaryMeta.snapshot?.tables) {
      restoreTenantBackupJson(db, canonicalId, primaryMeta.snapshot, {
        actorUsername: 'system-hydration',
      });
    } else if (Array.isArray(primaryMeta.branches) && primaryMeta.branches.length > 0) {
      for (const b of primaryMeta.branches) {
        db.prepare(`
          INSERT INTO branches (id, tenant_id, name, address, phone, is_active, created_at)
          VALUES (?, ?, ?, ?, ?, ?, COALESCE(?, datetime('now')))
        `).run(
          b.id,
          canonicalId,
          b.name,
          b.address || '',
          b.phone || '',
          b.is_active ?? 1,
          b.created_at || null
        );
      }
    }
  });

  return { hydrated: true, mode: 'primary-snapshot', tenantId: canonicalId };
}
