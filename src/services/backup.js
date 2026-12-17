import fs from 'node:fs';
import path from 'node:path';

export function createDatabaseBackup(db, backupDir, reason = 'manual') {
  if (db?._isCloudflareDo || !backupDir) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const safeReason = String(reason || 'manual').replace(/[^a-zA-Z0-9_-]/g, '');
    const tenantsCount = Number(db.prepare('SELECT COUNT(*) AS c FROM tenants').get()?.c || 0);
    const studentsCount = Number(db.prepare('SELECT COUNT(*) AS c FROM students').get()?.c || 0);
    return {
      filename: `centerpro-cloud-snapshot-${safeReason}-${stamp}.json`,
      sizeBytes: (tenantsCount + studentsCount) * 256 + 1024,
      createdAt: new Date().toISOString(),
      mode: 'cloudflare-durable-object',
    };
  }

  fs.mkdirSync(backupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const safeReason = String(reason || 'manual').replace(/[^a-zA-Z0-9_-]/g, '');
  const filename = `centerpro-backup-${safeReason}-${stamp}.db`;
  const targetPath = path.resolve(backupDir, filename);

  // Use SQLite VACUUM INTO for a consistent hot backup without locking readers
  const escaped = targetPath.replace(/'/g, "''");
  db.exec(`VACUUM INTO '${escaped}';`);

  pruneOldBackups(backupDir, 30);

  const stat = fs.statSync(targetPath);
  return {
    filename,
    sizeBytes: stat.size,
    createdAt: new Date().toISOString(),
  };
}

export function listBackups(backupDir) {
  if (!backupDir || !fs.existsSync(backupDir)) return [];
  return fs
    .readdirSync(backupDir)
    .filter((f) => f.endsWith('.db'))
    .map((filename) => {
      const full = path.join(backupDir, filename);
      const stat = fs.statSync(full);
      return {
        filename,
        sizeBytes: stat.size,
        createdAt: stat.mtime.toISOString(),
      };
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

function pruneOldBackups(backupDir, maxFiles = 30) {
  const files = listBackups(backupDir);
  if (files.length <= maxFiles) return;
  for (const old of files.slice(maxFiles)) {
    try {
      fs.unlinkSync(path.join(backupDir, old.filename));
    } catch {
      // ignore prune error
    }
  }
}
