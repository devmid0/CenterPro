import { DurableObject } from 'cloudflare:workers';
import { SCHEMA_SQL } from '../db/schema-sql.js';
import { seedDatabase } from '../db/seed.js';
import { ensureSchemaMigrations } from '../db/tx.js';
import { handleApiRequest } from '../routes/api-router.js';
import { sendError, sendJson } from '../routes/http.js';
import { configureRuntime, normalizeAdminRoute } from '../runtime.js';
import { DoSqliteAdapter } from './do-sqlite-adapter.js';

function headersToPlainObject(headers) {
  const out = {};
  for (const [k, v] of headers.entries()) {
    out[k.toLowerCase()] = v;
  }
  return out;
}

function buildHeaders(rawHeaders) {
  const h = new Headers();
  for (const [key, val] of Object.entries(rawHeaders || {})) {
    if (val === undefined || val === null) continue;
    if (Array.isArray(val)) {
      for (const item of val) {
        h.append(key, String(item));
      }
    } else if (key.toLowerCase() === 'set-cookie') {
      h.append('Set-Cookie', String(val));
    } else {
      h.set(key, String(val));
    }
  }
  return h;
}

async function runNodeStyleHandler(request, handlerFn) {
  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  const hasBody = method !== 'GET' && method !== 'HEAD';
  const rawBody = hasBody ? await request.text() : '';

  const req = {
    method,
    url: url.pathname + url.search,
    headers: headersToPlainObject(request.headers),
    _rawBody: rawBody,
  };

  let statusCode = 200;
  let responseHeaders = {};
  let responseBody = null;

  const res = {
    writeHead(status, hdrs = {}) {
      statusCode = status;
      responseHeaders = { ...responseHeaders, ...hdrs };
    },
    end(chunk = '') {
      responseBody = chunk;
    },
  };

  try {
    await handlerFn({ req, res, pathname: url.pathname });
  } catch (err) {
    sendError(res, err);
  }

  return new Response(responseBody ?? '', {
    status: statusCode,
    headers: buildHeaders(responseHeaders),
  });
}

export class CenterProStore extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.db = null;
    this.initialized = false;
  }

  async ensureBootstrapped(isHttps) {
    configureRuntime({
      secret: this.env.CENTERPRO_SECRET,
      superAdminUsername: this.env.SUPERADMIN_USERNAME,
      superAdminPassword: this.env.SUPERADMIN_PASSWORD,
      adminRoute: this.env.ADMIN_ROUTE,
      isCloudflare: true,
      secureCookies: isHttps,
    });

    if (this.initialized && this.db) return;

    await this.ctx.blockConcurrencyWhile(async () => {
      if (this.initialized && this.db) return;
      const adapter = new DoSqliteAdapter(this.ctx.storage);
      adapter.exec(SCHEMA_SQL);
      ensureSchemaMigrations(adapter);
      seedDatabase(adapter);
      this.db = adapter;
      this.initialized = true;
    });
  }

  async fetch(request) {
    const url = new URL(request.url);
    await this.ensureBootstrapped(url.protocol === 'https:');

    return runNodeStyleHandler(request, async ({ req, res, pathname }) => {
      const handled = await handleApiRequest({
        req,
        res,
        db: this.db,
        pathname,
        backupDir: null,
        uploadsDir: null,
      });
      if (!handled) {
        sendJson(res, 404, { error: { code: 'NOT_FOUND', message: 'المسار غير موجود' } });
      }
    });
  }
}

async function fetchStaticAsset(env, originUrl, assetPath, originalRequest, extraHeaders = {}) {
  const targetUrl = new URL(assetPath, originUrl);
  const assetReq = new Request(targetUrl.toString(), {
    method: originalRequest.method === 'HEAD' ? 'HEAD' : 'GET',
    headers: originalRequest.headers,
  });
  const resp = await env.ASSETS.fetch(assetReq);
  const headers = new Headers(resp.headers);
  for (const [k, v] of Object.entries(extraHeaders)) {
    headers.set(k, v);
  }
  return new Response(resp.body, {
    status: resp.status,
    statusText: resp.statusText,
    headers,
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const pathname = url.pathname;

    if (pathname.startsWith('/api/')) {
      const id = env.CENTERPRO_DB.idFromName('primary');
      const stub = env.CENTERPRO_DB.get(id);
      return stub.fetch(request);
    }

    if (request.method === 'GET' || request.method === 'HEAD') {
      const cleanPath = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
      const adminRoute = normalizeAdminRoute(env.ADMIN_ROUTE || '/admin');

      // Block direct /admin.html ALWAYS, and block /admin whenever a custom ADMIN_ROUTE is configured
      if (cleanPath.toLowerCase() === '/admin.html' || (cleanPath === '/admin' && adminRoute !== '/admin')) {
        return new Response(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'الصفحة غير موجودة' } }), {
          status: 404,
          headers: { 'Content-Type': 'application/json; charset=utf-8' },
        });
      }

      if (cleanPath === adminRoute) {
        return fetchStaticAsset(env, url, '/admin.html', request, {
          'Cache-Control': 'no-cache, must-revalidate',
          'X-Robots-Tag': 'noindex, nofollow',
        });
      }

      if (pathname === '/' || pathname === '/index.html') {
        return fetchStaticAsset(env, url, '/index.html', request, { 'Cache-Control': 'no-cache, must-revalidate' });
      }
      if (/^\/c\/[a-z0-9-]+\/portal\/?$/i.test(pathname)) {
        return fetchStaticAsset(env, url, '/portal.html', request, { 'Cache-Control': 'no-cache, must-revalidate' });
      }
      if (/^\/c\/[a-z0-9-]+\/?$/i.test(pathname)) {
        return fetchStaticAsset(env, url, '/app.html', request, { 'Cache-Control': 'no-cache, must-revalidate' });
      }
    }

    return env.ASSETS.fetch(request);
  },
};
