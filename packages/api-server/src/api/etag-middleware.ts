// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { createHash } from 'crypto';
import type { Request, Response, NextFunction } from 'express';

/** An entity tag without its weak marker (`W/"x"` → `"x"`). */
function opaqueTag(tag: string): string {
  return tag.trim().replace(/^W\//, '');
}

/**
 * Does `If-None-Match` match `etag`? RFC 9110 §13.1.2: the header is `*` or a
 * comma-separated list of entity tags, compared WEAKLY (the `W/` prefix is
 * ignored on both sides). An exact-string compare missed a list sent by a cache
 * holding several variants, and a strong-form echo of our weak tag.
 */
function ifNoneMatchHits(header: string | undefined, etag: string): boolean {
  if (!header) return false;
  if (header.trim() === '*') return true;
  const ours = opaqueTag(etag);
  return header.split(',').some((tag) => opaqueTag(tag) === ours);
}

/**
 * Middleware that adds ETag support for conditional GET requests.
 * Generates a weak ETag from the response body hash.
 * Returns 304 Not Modified when the client's If-None-Match header matches.
 */
export function etagMiddleware() {
  return (req: Request, res: Response, next: NextFunction) => {
    // Only apply to GET requests
    if (req.method !== 'GET') return next();

    res.json = (body: unknown) => {
      // Serialize once, hash, and send — avoids double JSON.stringify
      const serialized = JSON.stringify(body);

      // Only ETag/304 SUCCESSFUL responses. For non-2xx (errors), skip the
      // conditional logic entirely — otherwise an error response whose body
      // happens to hash-match the client's If-None-Match would be turned into a
      // 304 Not Modified, making the client serve a stale (possibly successful)
      // cached body in place of the error.
      if (res.statusCode < 200 || res.statusCode >= 300) {
        res.setHeader('Content-Type', 'application/json');
        res.end(serialized);
        return res;
      }

      const hash = createHash('md5').update(serialized).digest('hex').slice(0, 16);
      const etag = `W/"${hash}"`;

      res.setHeader('ETag', etag);

      // Check If-None-Match header
      if (ifNoneMatchHits(req.headers['if-none-match'], etag)) {
        res.status(304).end();
        return res;
      }

      // Send pre-serialized body to avoid double JSON.stringify
      res.setHeader('Content-Type', 'application/json');
      res.end(serialized);
      return res;
    };

    next();
  };
}
