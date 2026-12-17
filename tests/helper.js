import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAppServer } from '../server.js';

export async function startTestApp() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'centerpro-test-'));
  const dbPath = path.join(tmpDir, 'test.db');
  const backupDir = path.join(tmpDir, 'backups');
  const uploadsDir = path.join(tmpDir, 'uploads');
  const publicDir = path.resolve('public');

  const app = createAppServer({
    dbPath,
    backupDir,
    uploadsDir,
    publicDir,
    enableDailyBackup: false,
  });

  await new Promise((resolve) => {
    app.server.listen(0, '127.0.0.1', resolve);
  });
  const addr = app.server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  return {
    baseUrl,
    db: app.db,
    tmpDir,
    async cleanup() {
      await app.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

export class TestClient {
  constructor(baseUrl) {
    this.baseUrl = baseUrl;
    this.cookies = new Map();
  }

  async request(urlPath, { method = 'GET', body = null, headers = {} } = {}) {
    const reqHeaders = { ...headers };
    if (this.cookies.size > 0) {
      reqHeaders.Cookie = [...this.cookies.entries()]
        .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
        .join('; ');
    }
    let payload;
    if (body !== null && body !== undefined) {
      reqHeaders['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }

    const res = await fetch(`${this.baseUrl}${urlPath}`, {
      method,
      headers: reqHeaders,
      body: payload,
    });

    const setCookies = typeof res.headers.getSetCookie === 'function'
      ? res.headers.getSetCookie()
      : (res.headers.get('set-cookie') ? [res.headers.get('set-cookie')] : []);

    for (const raw of setCookies) {
      const firstPart = raw.split(';')[0];
      const eq = firstPart.indexOf('=');
      if (eq !== -1) {
        const k = firstPart.slice(0, eq).trim();
        const v = decodeURIComponent(firstPart.slice(eq + 1).trim());
        if (v === '') this.cookies.delete(k);
        else this.cookies.set(k, v);
      }
    }

    const ct = res.headers.get('content-type') || '';
    if (ct.includes('application/json')) {
      const data = await res.json();
      return { status: res.status, headers: res.headers, data };
    }
    const buf = Buffer.from(await res.arrayBuffer());
    return { status: res.status, headers: res.headers, data: buf.toString('utf8'), rawBytes: buf };
  }

  async loginStaff(slug, username, password = '123456') {
    return this.request(`/api/t/${slug}/auth/login`, {
      method: 'POST',
      body: { username, password },
    });
  }

  async loginPortal(slug, identifier, pin = '1234', studentId = null) {
    return this.request(`/api/t/${slug}/portal/login`, {
      method: 'POST',
      body: { identifier, pin, studentId },
    });
  }
}
