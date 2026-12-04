import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer as createHttpServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { extname, join, normalize, sep } from 'node:path';
import { isPgError, withTx, type Client, type Pool } from '../db.js';
import type { FundingProvider } from '../funding/provider.js';
import { runIdempotent, validateKey, type FinalTx, type StoredResponse } from '../idempotency.js';
import { findUser } from '../services/users.js';
import openapi from '../openapi.json' with { type: 'json' };
import { DOCS_PAGE } from './docs-page.js';
import { ApiError, insufficientFunds } from './errors.js';
import { Router, type Method } from './router.js';
import { asObject, isUuid, type Json } from './validate.js';

export interface AppDeps {
  pool: Pool;
  funding: FundingProvider;
  holdDefaultTtlSeconds: number;
  /** Folder with the built web UI (index.html). Optional in tests. */
  webDir?: string;
  /** Called with unexpected errors. Defaults to console.error. */
  onError?: (err: unknown) => void;
}

export type Auth = 'none' | 'user' | 'admin';

export interface Ctx {
  deps: AppDeps;
  method: Method;
  path: string;
  params: Record<string, string>;
  query: URLSearchParams;
  body: Json;
  /** Set for routes with auth "user". */
  userId: string;
  actor: string;
  idempotencyKey: string | undefined;
  /** Runs the final transaction. For POSTs it also stores the idempotent response. */
  finalTx: FinalTx;
}

export type Handler = (ctx: Ctx) => Promise<StoredResponse>;
export interface RouteDef {
  auth: Auth;
  handler: Handler;
}

const MAX_BODY_BYTES = 64 * 1024;

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new ApiError(413, 'payload_too_large', `Request body is over ${MAX_BODY_BYTES} bytes`));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  const payload = status === 204 ? '' : JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
  res.end(payload);
}

/** Turns database constraint failures that can reach users into API errors. */
export function translateDbError(err: unknown): unknown {
  if (isPgError(err) && err.code === '23514' && err.constraint === 'accounts_balance_nonnegative') {
    return insufficientFunds(0, 0);
  }
  return err;
}

function guardTx(run: FinalTx): FinalTx {
  return (fn) =>
    run(async (client: Client) => {
      try {
        return await fn(client);
      } catch (err) {
        throw translateDbError(err);
      }
    });
}

function serveStatic(webDir: string | undefined, path: string, res: ServerResponse): void {
  const index = webDir ? join(webDir, 'index.html') : undefined;
  if (!webDir || !index || !existsSync(index)) {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(
      '<!doctype html><title>wallet-service</title><p>The web UI is not built. Run <code>npm run build</code>, ' +
        'then restart. The API is live at <a href="/docs">/docs</a>.</p>',
    );
    return;
  }
  const root = normalize(webDir + sep);
  const requested = normalize(join(webDir, decodeURIComponent(path)));
  const file = requested.startsWith(root) && existsSync(requested) && statSync(requested).isFile() ? requested : index;
  // Unknown paths without an extension are client side routes.
  if (file === index && extname(path) !== '' && path !== '/') {
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('Not found');
    return;
  }
  const isAsset = file.includes(`${sep}assets${sep}`);
  res.writeHead(200, {
    'content-type': MIME[extname(file)] ?? 'application/octet-stream',
    'cache-control': isAsset ? 'public, max-age=31536000, immutable' : 'no-cache',
    'x-content-type-options': 'nosniff',
  });
  createReadStream(file).pipe(res);
}

export function createApp(deps: AppDeps, router: Router<RouteDef>) {
  const onError = deps.onError ?? ((err: unknown) => console.error(err));

  async function handleApi(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    const method = (req.method ?? 'GET').toUpperCase();
    const match = router.match(method, url.pathname);
    if (match.kind === 'not_found') throw new ApiError(404, 'not_found', `No route for ${method} ${url.pathname}`);
    if (match.kind === 'method_not_allowed') {
      throw new ApiError(405, 'method_not_allowed', `Use ${match.allowed.join(' or ')} for ${url.pathname}`);
    }
    const { handler, auth } = match.handler;

    let userId = '';
    let actor = 'anonymous';
    if (auth === 'user') {
      const header = req.headers['x-user-id'];
      const id = Array.isArray(header) ? header[0] : header;
      if (!isUuid(id)) throw new ApiError(401, 'unauthenticated', 'Send the demo user id in the X-User-Id header');
      const user = await findUser(deps.pool, id);
      if (!user) throw new ApiError(401, 'unauthenticated', 'Unknown user in X-User-Id');
      userId = user.id;
      actor = `user:${user.id}`;
    } else if (auth === 'admin') {
      actor = 'admin';
    }

    let body: Json = {};
    if (method === 'POST' || method === 'PUT') {
      const raw = await readBody(req);
      if (raw.trim() !== '') {
        try {
          body = asObject(JSON.parse(raw));
        } catch (err) {
          if (err instanceof ApiError) throw err;
          throw new ApiError(400, 'invalid_json', 'Request body is not valid JSON');
        }
      }
    }

    const base = {
      deps,
      method: method as Method,
      path: url.pathname,
      params: match.params,
      query: url.searchParams,
      body,
      userId,
      actor,
    };

    if (method !== 'POST') {
      const result = await handler({ ...base, idempotencyKey: undefined, finalTx: guardTx((fn) => withTx(deps.pool, fn)) });
      sendJson(res, result.status, result.body);
      return;
    }

    const rawKey = req.headers['idempotency-key'];
    const key = validateKey(Array.isArray(rawKey) ? rawKey[0] : rawKey);
    const result = await runIdempotent(
      deps.pool,
      { actor, key, method, path: url.pathname, body },
      (finalTx) => handler({ ...base, idempotencyKey: key, finalTx: guardTx(finalTx) }),
    );
    sendJson(res, result.status, result.body, {
      'idempotency-key': key,
      ...(result.replayed ? { 'idempotent-replayed': 'true' } : {}),
    });
  }

  return async function listener(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (req.method === 'GET' && url.pathname === '/openapi.json') {
      sendJson(res, 200, openapi, { 'cache-control': 'no-cache' });
      return;
    }
    if (req.method === 'GET' && (url.pathname === '/docs' || url.pathname === '/docs/')) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' });
      res.end(DOCS_PAGE);
      return;
    }
    const isApi = url.pathname.startsWith('/v1/') || url.pathname === '/health';
    if (!isApi) {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        sendJson(res, 404, new ApiError(404, 'not_found', 'Not found').toBody());
        return;
      }
      serveStatic(deps.webDir, url.pathname, res);
      return;
    }
    try {
      await handleApi(req, res, url);
    } catch (raw) {
      const err = translateDbError(raw);
      if (err instanceof ApiError) {
        sendJson(res, err.status, err.toBody());
        return;
      }
      onError(err);
      if (!res.headersSent) sendJson(res, 500, new ApiError(500, 'internal_error', 'Something went wrong').toBody());
      else res.end();
    }
  };
}

export function createServer(deps: AppDeps, router: Router<RouteDef>): Server {
  const listener = createApp(deps, router);
  return createHttpServer((req, res) => void listener(req, res));
}
