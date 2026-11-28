// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The app Lighthouse CI scores: the PRODUCTION build (the standalone server) behind the
 * e2e suite's stub platform (e2e/support/backend.ts and its fixtures), on one
 * origin. `/api/**` is answered by the same `stubBackend` handlers the
 * journeys use — no platform, no database, no secrets — and everything else
 * is proxied to Next.
 *
 * The e2e stub lives in the page (`page.route`); here it is driven over HTTP
 * through a minimal stand-in for the Playwright `Page`/`Route` surface
 * `stubBackend` touches. Two stubs answer: signed out, and signed in as a
 * tenant owner whose org has a team, with the fixtures the key pages read. A
 * request carries the signed-in session when it has the {@link SESSION_COOKIE}
 * cookie, which lighthouse/sign-in.cjs sets (with the app's `pb.session`
 * marker) before each authenticated page — the stub's stand-in for the
 * platform's refresh cookie.
 *
 *   node --import ./lighthouse/ts-resolve.mjs lighthouse/stub-server.ts
 *
 * Needs `next build` first. LHCI_PORT (default 3320) is the origin Lighthouse
 * loads; Next listens privately on LHCI_PORT + 1.
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { Page, Request, Route } from '@playwright/test';
import { ok, stubBackend, type Backend } from '../e2e/support/backend';
import { stubBilling } from '../e2e/support/fixtures/billing';
import { PIPELINE, stubDeployablePipeline } from '../e2e/support/fixtures/deploys';
import { stubInbox } from '../e2e/support/fixtures/inbox';
import { OWNER_WITH_TEAM, stubMembers } from '../e2e/support/fixtures/members';
import { listOf, pluginRow } from '../e2e/support/fixtures/plugins';
import { SESSION_COOKIE } from './session.cjs';

const PORT = Number(process.env.LHCI_PORT ?? 3320);
const NEXT_PORT = PORT + 1;

type RouteHandler = (route: Route) => Promise<void>;

/** A request as `stubBackend`'s route handler reads it, plus where its answer goes. */
interface StubExchange { method: string; url: string; headers: Record<string, string>; body: string; res: ServerResponse }

/**
 * Build a stub on a stand-in page: `stubBackend` registers one `**\/api/**`
 * route handler and browser-side init scripts / bindings. The latter belong to
 * a Playwright page and have nothing to do over HTTP; the handler is kept.
 */
async function httpStub(setUp: (api: Backend) => void): Promise<(x: StubExchange) => Promise<void>> {
  let handler: RouteHandler | undefined;
  const page = {
    on: () => page,
    addInitScript: async () => undefined,
    exposeBinding: async () => undefined,
    route: async (_pattern: string, h: RouteHandler) => { handler = h; },
  };
  const api = await stubBackend(page as unknown as Page);
  setUp(api);
  if (!handler) throw new Error('stubBackend registered no route handler');
  const route = handler;
  return async ({ method, url, headers, body, res }) => {
    const request = {
      method: () => method,
      url: () => url,
      allHeaders: async () => headers,
      postData: () => body || null,
      postDataJSON: () => (body ? JSON.parse(body) : null),
    };
    await route({
      request: () => request as unknown as Request,
      fulfill: async (reply: { status?: number; contentType?: string; headers?: Record<string, string>; body?: string }) => {
        res.writeHead(reply.status ?? 200, { ...(reply.contentType ? { 'content-type': reply.contentType } : {}), ...reply.headers });
        res.end(reply.body ?? '');
      },
    } as unknown as Route);
  };
}

const PIPELINES = ok({
  pipelines: [PIPELINE, { ...PIPELINE, id: '55555555-5555-4555-8555-555555555556', project: 'api', pipelineName: 'acme-api-pipeline', visibility: 'private' }],
  pagination: { total: 2, limit: 25, offset: 0, hasMore: false },
});

const signedOut = await httpStub(() => undefined);
const signedIn = await httpStub((api) => {
  api.signIn(OWNER_WITH_TEAM);
  stubInbox(api, OWNER_WITH_TEAM);
  stubMembers(api);
  stubBilling(api);
  stubDeployablePipeline(api);
  // After stubInbox, which answers the list with the inbox's own rows.
  api.on('GET /api/pipelines', PIPELINES);
  api.on('GET /api/plugins', listOf([
    pluginRow(),
    pluginRow({ id: '44444444-4444-4444-8444-444444444445', name: 'node-build', version: '2.3.1', category: 'language', description: 'Build Node apps' }),
  ]));
});

const hasSession = (req: IncomingMessage) => (req.headers.cookie ?? '').split(/;\s*/).includes(`${SESSION_COOKIE}=1`);

async function answerApi(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const headers = Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k, Array.isArray(v) ? v.join(', ') : v ?? '']));
  const stub = hasSession(req) ? signedIn : signedOut;
  await stub({ method: req.method ?? 'GET', url: `http://localhost:${PORT}${req.url}`, headers, body: Buffer.concat(chunks).toString('utf8'), res });
}

function proxyToNext(req: IncomingMessage, res: ServerResponse): void {
  const upstream = http.request({ host: '127.0.0.1', port: NEXT_PORT, method: req.method, path: req.url, headers: req.headers }, (up) => {
    res.writeHead(up.statusCode ?? 502, up.headers);
    up.pipe(res);
  });
  upstream.on('error', (err) => { res.writeHead(502, { 'content-type': 'text/plain' }); res.end(`next server: ${err.message}`); });
  req.pipe(upstream);
}

/**
 * Serve the build the way the image does (frontend/Dockerfile): the standalone
 * server with `.next/static` and `public/` beside it — staged into a private
 * copy, so a `next build` started while Lighthouse runs cannot swap chunks
 * under the pages being scored. Symlinks are copied as links: the standalone
 * tree's node_modules are relative links inside it.
 */
function stageStandalone(): string {
  const app = path.resolve(import.meta.dirname, '..');
  const standalone = path.join(app, '.next/standalone');
  if (!fs.existsSync(path.join(standalone, 'frontend/server.js'))) {
    throw new Error(`no standalone build in ${standalone}: run \`next build\` (pnpm run compile) first`);
  }
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'pb-lhci-'));
  const copy = (from: string, to: string) => fs.cpSync(from, path.join(stage, to), { recursive: true, verbatimSymlinks: true });
  copy(standalone, '.');
  copy(path.join(app, '.next/static'), 'frontend/.next/static');
  copy(path.join(app, 'public'), 'frontend/public');
  return stage;
}

const stage = stageStandalone();
const removeStage = () => fs.rmSync(stage, { recursive: true, force: true });
const next = spawn(process.execPath, ['frontend/server.js'], {
  cwd: stage,
  stdio: ['ignore', 'inherit', 'inherit'],
  env: { ...process.env, NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1', PORT: String(NEXT_PORT), HOSTNAME: '127.0.0.1' },
});
next.on('exit', (code) => { console.error(`next server exited (${code})`); removeStage(); process.exit(code ?? 1); });
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => { next.removeAllListeners('exit'); next.kill(signal); removeStage(); process.exit(0); });
}

async function nextIsUp(): Promise<boolean> {
  try { return (await fetch(`http://127.0.0.1:${NEXT_PORT}/robots.txt`)).ok; } catch { return false; }
}
const deadline = Date.now() + 60_000;
while (!(await nextIsUp())) {
  if (Date.now() > deadline) throw new Error(`the Next server did not answer on :${NEXT_PORT} within 60s (run \`next build\` first)`);
  await new Promise((r) => setTimeout(r, 250));
}

http.createServer((req, res) => {
  if (req.url?.startsWith('/api/')) {
    answerApi(req, res).catch((err: Error) => { res.writeHead(500, { 'content-type': 'text/plain' }); res.end(err.stack); });
  } else {
    proxyToNext(req, res);
  }
}).listen(PORT, () => console.log(`lighthouse stub platform ready on http://localhost:${PORT}`));
