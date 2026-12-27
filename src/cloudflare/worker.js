import { DurableObject } from 'cloudflare:workers';
import { SCHEMA_SQL } from '../db/schema-sql.js';
import { seedDatabase } from '../db/seed.js';
import { ensurePreSchemaMigrations, ensureSchemaMigrations } from '../db/tx.js';
import { handleApiRequest } from '../routes/api-router.js';
import { sendError, sendJson } from '../routes/http.js';
import { configureRuntime, normalizeAdminRoute, runtimeState } from '../runtime.js';
import { DoSqliteAdapter } from './do-sqlite-adapter.js';
import { createDoInternalRpc, handleInternalRequest } from './internal-rpc.js';
import { DEMO_SLUGS, hydrateTenantShardFromPrimary } from './shard-hydration.js';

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
    this.shardRole = null;
  }

  async ensureBootstrapped(isHttps, shardHeader = 'primary', pathname = '') {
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
      let adapter = this.db;
      if (!adapter) {
        adapter = new DoSqliteAdapter(this.ctx.storage);
        ensurePreSchemaMigrations(adapter);
        adapter.exec(SCHEMA_SQL);
        ensureSchemaMigrations(adapter);
      }

      const shard = String(shardHeader || 'primary').toLowerCase();
      this.shardRole = shard;

      if (shard.startsWith('tenant:')) {
        const slug = shard.slice(7);
        const skipHydration =
          pathname === '/_internal/tenant/provision' ||
          pathname === '/_internal/tenant/delete';

        if (!skipHydration) {
          const tenantCount = Number(adapter.prepare('SELECT COUNT(*) AS c FROM tenants').get()?.c || 0);
          if (tenantCount === 0) {
            const internalRpc = createDoInternalRpc(this.env, runtimeState.secret);
            await hydrateTenantShardFromPrimary({
              db: adapter,
              slug,
              internalRpc,
              demoSlugs: DEMO_SLUGS,
            });
          }
        }

        this.db = adapter;
        const finalCount = Number(adapter.prepare('SELECT COUNT(*) AS c FROM tenants').get()?.c || 0);
        this.initialized = finalCount > 0;
      } else {
        seedDatabase(adapter);
        this.db = adapter;
        this.initialized = true;
      }
    });
  }

  async fetch(request) {
    const url = new URL(request.url);
    const shardHeader = request.headers.get('x-centerpro-shard') || 'primary';
    await this.ensureBootstrapped(url.protocol === 'https:', shardHeader, url.pathname);

    const internalRpc = createDoInternalRpc(this.env, runtimeState.secret);

    return runNodeStyleHandler(request, async ({ req, res, pathname }) => {
      if (pathname.startsWith('/_internal/')) {
        const handled = await handleInternalRequest({
          req,
          res,
          db: this.db,
          pathname,
          secret: runtimeState.secret,
        });
        if (handled === false) {
          sendJson(res, 404, { error: { code: 'NOT_FOUND', message: 'المسار الداخلي غير موجود' } });
        }
        return;
      }

      const handled = await handleApiRequest({
        req,
        res,
        db: this.db,
        pathname,
        backupDir: null,
        uploadsDir: null,
        internalRpc,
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

    // Never expose internal DO RPC endpoints externally
    if (pathname.startsWith('/_internal/')) {
      return new Response(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'المسار غير موجود' } }), {
        status: 404,
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
      });
    }

    if (pathname.startsWith('/api/')) {
      const tenantMatch = /^\/api\/t\/([a-z0-9-]+)(\/.*)?$/i.exec(pathname);
      let shardName = 'primary';
      if (tenantMatch) {
        shardName = `tenant:${tenantMatch[1].toLowerCase()}`;
      }

      const id = env.CENTERPRO_DB.idFromName(shardName);
      const stub = env.CENTERPRO_DB.get(id);
      const fwdHeaders = new Headers(request.headers);
      fwdHeaders.set('X-CenterPro-Shard', shardName);
      const fwdReq = new Request(request, { headers: fwdHeaders });
      return stub.fetch(fwdReq);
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
