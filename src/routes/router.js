import fs from 'node:fs';
import path from 'node:path';
import { runtimeState } from '../runtime.js';
import { safeResolvePublicPath } from '../security/sanitize.js';
import { handleApiRequest } from './api-router.js';
import { sendError, sendJson } from './http.js';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function serveFile(res, filePath) {
  if (!filePath || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    return false;
  }
  const ext = path.extname(filePath).toLowerCase();
  const mime = MIME_TYPES[ext] || 'application/octet-stream';
  const content = fs.readFileSync(filePath);
  const noCacheExts = new Set(['.html', '.js', '.css']);
  res.writeHead(200, {
    'Content-Type': mime,
    'Cache-Control': noCacheExts.has(ext) || filePath.endsWith('sw.js') ? 'no-cache, must-revalidate' : 'public, max-age=3600',
  });
  res.end(content);
  return true;
}

export function createRequestHandler({ db, publicDir, backupDir, uploadsDir }) {
  return async function requestHandler(req, res) {
    try {
      const url = new URL(req.url || '/', 'http://localhost');
      const pathname = url.pathname;

      if (pathname.startsWith('/api/')) {
        await handleApiRequest({ req, res, db, pathname, backupDir, uploadsDir });
        return;
      }

      // SPA & Static File Routes (strictly scoped to publicDir)
      if (req.method === 'GET' || req.method === 'HEAD') {
        const cleanPath = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;

        // Always block direct access to admin.html
        if (cleanPath.toLowerCase() === '/admin.html') {
          sendJson(res, 404, { error: { code: 'NOT_FOUND', message: 'الصفحة غير موجودة' } });
          return;
        }

        // Serve Founder panel ONLY on the configured secret ADMIN_ROUTE
        if (cleanPath === runtimeState.adminRoute) {
          serveFile(res, path.join(publicDir, 'admin.html'));
          return;
        }

        if (pathname === '/' || pathname === '/index.html') {
          serveFile(res, path.join(publicDir, 'index.html'));
          return;
        }
        if (/^\/c\/[a-z0-9-]+\/portal\/?$/i.test(pathname)) {
          serveFile(res, path.join(publicDir, 'portal.html'));
          return;
        }
        if (/^\/c\/[a-z0-9-]+\/?$/i.test(pathname)) {
          serveFile(res, path.join(publicDir, 'app.html'));
          return;
        }
        if (pathname === '/sw.js') {
          serveFile(res, path.join(publicDir, 'sw.js'));
          return;
        }

        const safePath = safeResolvePublicPath(publicDir, pathname);
        if (safePath && serveFile(res, safePath)) {
          return;
        }
      }

      sendJson(res, 404, { error: { code: 'NOT_FOUND', message: 'الصفحة غير موجودة' } });
    } catch (err) {
      sendError(res, err);
    }
  };
}
