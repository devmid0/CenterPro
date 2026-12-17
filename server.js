import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { PORT } from './src/config.js';
import { openDatabase } from './src/db/database.js';
import { seedDatabase } from './src/db/seed.js';
import { createRequestHandler } from './src/routes/router.js';
import { createDatabaseBackup } from './src/services/backup.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export function createAppServer({
  dbPath = path.join(__dirname, 'data', 'centerpro.db'),
  backupDir = path.join(__dirname, 'data', 'backups'),
  uploadsDir = path.join(__dirname, 'data', 'uploads'),
  publicDir = path.join(__dirname, 'public'),
  enableDailyBackup = false,
} = {}) {
  fs.mkdirSync(backupDir, { recursive: true });
  fs.mkdirSync(uploadsDir, { recursive: true });

  const db = openDatabase(dbPath);
  seedDatabase(db);

  const handler = createRequestHandler({ db, publicDir, backupDir, uploadsDir });
  const server = http.createServer(handler);

  let backupTimer = null;
  if (enableDailyBackup) {
    // Run daily automatic backup every 24 hours (unref'd so it won't block clean shutdown)
    backupTimer = setInterval(() => {
      try {
        createDatabaseBackup(db, backupDir, 'daily');
      } catch (err) {
        console.error('[CenterPro Daily Backup Error]', err);
      }
    }, 24 * 60 * 60 * 1000);
    backupTimer.unref();
  }

  return {
    server,
    db,
    close() {
      if (backupTimer) clearInterval(backupTimer);
      return new Promise((resolve) => {
        server.close(() => {
          try {
            db.close();
          } catch {
            // ignore close error
          }
          resolve();
        });
      });
    },
  };
}

const isMainModule =
  process.argv[1] &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isMainModule) {
  const app = createAppServer({ enableDailyBackup: true });
  app.server.listen(PORT, () => {
    console.log(`CenterPro (سنتر برو) is running at http://localhost:${PORT}`);
  });
}
