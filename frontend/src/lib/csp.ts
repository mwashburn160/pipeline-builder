// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Content-Security-Policy for the Next.js app, built per request.
 *
 * Scripts are allowed by NONCE, not by `'unsafe-inline'`: `proxy.ts` mints a
 * fresh nonce for every document request, sends it in the CSP response header,
 * and forwards it to the renderer in the `x-nonce` request header, where
 * `_document` stamps it on every script Next emits (`<Head nonce>` /
 * `<NextScript nonce>`). `'strict-dynamic'` then lets those trusted scripts load
 * the rest of the chunk graph, so the build's hashed chunk names never have to be
 * listed. An injected `<script>` carries no nonce and does not run.
 *
 * A nonce only works on a response rendered for the request that minted it, so
 * every page is server-rendered (`App.getInitialProps` in `_app.tsx` opts the
 * whole app out of static optimization). A statically prerendered page would be
 * served with the build-time HTML — no nonce — and none of its scripts would run.
 *
 * This is the ONLY policy app documents carry: the gateway's nginx adds its own
 * (strict, script-free) fallback only to responses whose upstream sent none, so
 * the two never stack (two CSP headers would be intersected by the browser).
 *
 * `style-src` keeps `'unsafe-inline'`: React `style={…}` props and the
 * animation library write inline styles, and a style injection cannot run code.
 *
 * Violations are reported to the same-origin `/client-errors` relay (which
 * forwards them to the `ERROR_REPORT_URL` collector, or drops them when none is
 * set): `report-uri` for browsers without the Reporting API, `report-to` plus
 * the `Reporting-Endpoints` header for those with it.
 */
import { CLIENT_ERROR_PATH } from './error-report-relay';
import type { IncomingMessage } from 'node:http';

/** Request header carrying the per-request nonce from the proxy to the renderer. */
export const NONCE_HEADER = 'x-nonce';

/** 128 random bits, base64 — the size the CSP spec recommends as a floor. */
export function generateNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

/** The `report-to` group name, declared by {@link REPORTING_ENDPOINTS}. */
export const CSP_REPORT_GROUP = 'csp';

/** `Reporting-Endpoints` header value naming the CSP report group's URL. */
export const REPORTING_ENDPOINTS = `${CSP_REPORT_GROUP}="${CLIENT_ERROR_PATH}"`;

export interface CspOptions {
  /** `next dev`: adds `'unsafe-eval'`, which React's development build needs to
   *  rebuild server error stacks in the browser. Production never gets it. */
  dev?: boolean;
  /** The request reached the gateway over HTTPS: adds `upgrade-insecure-requests`.
   *  Not sent on plain HTTP, where upgrading same-origin subresources to
   *  `https://` would break the page (the local `:8080` listener). */
  https?: boolean;
}

/**
 * The policy for one response.
 *
 * `'self'` stays in `script-src` beside the nonce as the fallback for browsers
 * that predate `'strict-dynamic'` (CSP3 browsers ignore host sources once
 * `'strict-dynamic'` is present).
 */
export function buildContentSecurityPolicy(nonce: string, { dev = false, https = false }: CspOptions = {}): string {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ''}`,
    // Explicit, because a worker otherwise falls back to `script-src`, where
    // `'strict-dynamic'` voids `'self'` — and `new Worker(url)` carries no nonce.
    // The proof-of-work solver (public/workers/) is the one worker.
    "worker-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    // data: for the inline SVGs in the compiled CSS (form-control icons);
    // blob: for authenticated attachment images (lib/attachment-image-cache.ts).
    "img-src 'self' data: blob:",
    // next/font self-hosts every face under /_next/static/media.
    "font-src 'self'",
    // Same-origin only: every API call, SSE stream and the /ws websocket go
    // through the gateway on this origin (CSP3 `'self'` matches ws:/wss: on the
    // same host). Error reports use the same-origin `/client-errors` relay,
    // never the collector directly. The app calls no third-party origin.
    "connect-src 'self'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    // Every form submits through a JS handler to the same origin; there is no
    // cross-origin form target (IdP and Checkout hand-offs are navigations).
    "form-action 'self'",
    "object-src 'none'",
    ...(https ? ['upgrade-insecure-requests'] : []),
    `report-uri ${CLIENT_ERROR_PATH}`,
    `report-to ${CSP_REPORT_GROUP}`,
  ].join('; ');
}

/**
 * The nonce the proxy attached to this request, for server-side code that
 * renders an inline `<script>` (`_document`, `getServerSideProps`). Undefined
 * outside a request (build-time prerender) or when the proxy did not run.
 */
export function requestNonce(req: Pick<IncomingMessage, 'headers'> | undefined): string | undefined {
  const value = req?.headers?.[NONCE_HEADER];
  const nonce = Array.isArray(value) ? value[0] : value;
  // base64 alphabet only: the value is interpolated into an HTML attribute.
  return nonce && /^[A-Za-z0-9+/=]+$/.test(nonce) ? nonce : undefined;
}
