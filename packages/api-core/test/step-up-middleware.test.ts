// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Tests for the shared api-core step-up gate (src/middleware/step-up.ts):
 * verifyStepUpToken, consumeStepUpJti (single-use), and the requireStepUp
 * middleware. A step-up token is a USER token: ES256, signed by platform,
 * verified against the published JWKS (installed here in-memory). Uses the
 * in-memory jti store (no Redis env is set, so createEnvRedisClient returns null
 * and the mem fallback is used).
 */

import { jest, describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import type { Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { requireStepUp, verifyStepUpToken, consumeStepUpJti } from '../src/middleware/step-up.js';
import type { AnyFn } from '../src/testing/any-fn.js';
import {
  generateTestSigningKey, installTestJwks, signTestUserToken, uninstallTestJwks,
  type TestSigningKey,
} from '../src/testing/user-tokens.js';

const SECRET = 'test-step-up-secret';

let signingKey: TestSigningKey;

beforeAll(() => {
  process.env.JWT_SECRET = SECRET;
  // Force the in-memory jti path (no cross-instance Redis in unit tests).
  delete process.env.REDIS_URL;
  delete process.env.REDIS_SENTINELS;
  signingKey = generateTestSigningKey();
  installTestJwks([signingKey]);
});

afterAll(() => uninstallTestJwks());

let jtiSeq = 0;
/** Sign a step-up token with a unique jti (so single-use tests don't collide). */
function signStepUp(overrides: Record<string, unknown> = {}, key: TestSigningKey = signingKey): string {
  return signTestUserToken({ type: 'step-up', sub: 'user-1', method: 'totp', jti: `jti-${jtiSeq++}`, ...overrides }, { key, expiresIn: 60 });
}

function mockReq(overrides: Partial<Request> = {}): Request {
  return { headers: {}, user: undefined, ...overrides } as unknown as Request;
}
function mockRes(): Response & { _status: number; _json: { code?: string } } {
  const res = {
    _status: 0,
    _json: {} as { code?: string },
    status(code: number) { res._status = code; return res; },
    json(body: unknown) { res._json = body as { code?: string }; return res; },
  };
  return res as unknown as Response & { _status: number; _json: { code?: string } };
}

describe('verifyStepUpToken', () => {
  it('accepts a well-formed step-up token', async () => {
    const payload = await verifyStepUpToken(await signStepUp({ sub: 'abc' }));
    expect(payload.type).toBe('step-up');
    expect(payload.sub).toBe('abc');
    expect(payload.jti).toBeTruthy();
  });

  it('rejects a plain access token (wrong type) that shares the signing key', async () => {
    const access = await signTestUserToken({ type: 'access', sub: 'abc', jti: 'j' }, { key: signingKey, expiresIn: 60 });
    await expect(verifyStepUpToken(access)).rejects.toThrow();
  });

  it('rejects a step-up token missing a jti', async () => {
    const noJti = await signTestUserToken({ type: 'step-up', sub: 'abc', method: 'totp' }, { key: signingKey, expiresIn: 60 });
    await expect(verifyStepUpToken(noJti)).rejects.toThrow();
  });

  it('rejects a step-up token without a method (platform always sets one)', async () => {
    const noMethod = await signTestUserToken({ type: 'step-up', sub: 'abc', jti: 'j-nomethod' }, { key: signingKey, expiresIn: 60 });
    await expect(verifyStepUpToken(noMethod)).rejects.toThrow('INVALID_STEP_UP_TOKEN');
  });

  it('rejects a bad signature', async () => {
    await expect(verifyStepUpToken(await signStepUp({}, generateTestSigningKey()))).rejects.toThrow();
  });

  it('rejects an HS256 step-up token signed with the shared JWT_SECRET', async () => {
    const forged = jwt.sign({ type: 'step-up', sub: 'abc', method: 'totp', jti: 'j-hs' }, SECRET, { expiresIn: 60 });
    await expect(verifyStepUpToken(forged)).rejects.toThrow();
  });

  it('accepts a token signed with a RETIRING key that is still published', async () => {
    const retiring = generateTestSigningKey();
    installTestJwks([signingKey, retiring]);
    try {
      expect((await verifyStepUpToken(await signStepUp({ sub: 'rot' }, retiring))).sub).toBe('rot');
    } finally {
      installTestJwks([signingKey]);
    }
  });
});

describe('consumeStepUpJti', () => {
  it('claims a jti once, rejects the replay', async () => {
    const exp = Math.floor(Date.now() / 1000) + 60;
    expect(await consumeStepUpJti('unique-jti-A', exp)).toBe(true);
    expect(await consumeStepUpJti('unique-jti-A', exp)).toBe(false);
  });
});

describe('requireStepUp middleware', () => {
  const okUser = { sub: 'user-1' };

  it('401 UNAUTHORIZED when there is no authenticated user', async () => {
    const res = mockRes();
    const next = jest.fn<AnyFn>();
    await requireStepUp(mockReq({ user: undefined }), res, next);
    expect(res._status).toBe(401);
    expect(res._json.code).toBe('UNAUTHORIZED');
    expect(next).not.toHaveBeenCalled();
  });

  it('401 STEP_UP_REQUIRED when the header is absent', async () => {
    const res = mockRes();
    const next = jest.fn<AnyFn>();
    await requireStepUp(mockReq({ user: okUser as never }), res, next);
    expect(res._status).toBe(401);
    expect(res._json.code).toBe('STEP_UP_REQUIRED');
    expect(next).not.toHaveBeenCalled();
  });

  it('SKIPS a verified service principal (no header needed) so internal S2S calls pass', async () => {
    const res = mockRes();
    const next = jest.fn<AnyFn>();
    // A service token carries `principalType: 'service'` (isServicePrincipal). It
    // structurally cannot produce a human step-up token, so the gate exempts it.
    await requireStepUp(mockReq({ user: { sub: 'service:platform', principalType: 'service' } as never }), res, next);
    expect(next).toHaveBeenCalledTimes(1);
    // The skip path proceeds without emitting a 401.
    expect(res._status).not.toBe(401);
  });

  it('401 STEP_UP_INVALID when the token is malformed', async () => {
    const res = mockRes();
    const next = jest.fn<AnyFn>();
    await requireStepUp(mockReq({ user: okUser as never, headers: { 'x-step-up-token': 'not-a-jwt' } }), res, next);
    expect(res._status).toBe(401);
    expect(res._json.code).toBe('STEP_UP_INVALID');
    expect(next).not.toHaveBeenCalled();
  });

  it('401 STEP_UP_INVALID for a token without a method, even on a gate with no { methods }', async () => {
    const res = mockRes();
    const next = jest.fn<AnyFn>();
    const token = await signTestUserToken({ type: 'step-up', sub: 'user-1', jti: `jti-${jtiSeq++}` }, { key: signingKey, expiresIn: 60 });
    await requireStepUp(mockReq({ user: okUser as never, headers: { 'x-step-up-token': token } }), res, next);
    expect(res._status).toBe(401);
    expect(res._json.code).toBe('STEP_UP_INVALID');
    expect(next).not.toHaveBeenCalled();
  });

  it('401 STEP_UP_MISMATCH when the token subject != caller', async () => {
    const res = mockRes();
    const next = jest.fn<AnyFn>();
    const token = await signStepUp({ sub: 'someone-else' });
    await requireStepUp(mockReq({ user: okUser as never, headers: { 'x-step-up-token': token } }), res, next);
    expect(res._status).toBe(401);
    expect(res._json.code).toBe('STEP_UP_MISMATCH');
    expect(next).not.toHaveBeenCalled();
  });

  it('calls next() for a valid, caller-bound, fresh token', async () => {
    const res = mockRes();
    const next = jest.fn<AnyFn>();
    const token = await signStepUp({ sub: 'user-1' });
    await requireStepUp(mockReq({ user: okUser as never, headers: { 'x-step-up-token': token } }), res, next);
    expect(next).toHaveBeenCalledTimes(1);
    expect(res._status).toBe(0);
  });

  it('401 STEP_UP_REPLAY when the same token is used twice', async () => {
    const token = await signStepUp({ sub: 'user-1' });
    const first = mockRes();
    const firstNext = jest.fn<AnyFn>();
    await requireStepUp(mockReq({ user: okUser as never, headers: { 'x-step-up-token': token } }), first, firstNext);
    expect(firstNext).toHaveBeenCalledTimes(1);

    const second = mockRes();
    const secondNext = jest.fn<AnyFn>();
    await requireStepUp(mockReq({ user: okUser as never, headers: { 'x-step-up-token': token } }), second, secondNext);
    expect(second._status).toBe(401);
    expect(second._json.code).toBe('STEP_UP_REPLAY');
    expect(secondNext).not.toHaveBeenCalled();
  });
});

describe('requireStepUp(options) — a throw past the gate', () => {
  it('forwards a downstream synchronous throw to next(err) instead of an unhandled rejection', async () => {
    const boom = new Error('downstream');
    const next = jest.fn<AnyFn>((err?: unknown) => { if (err === undefined) throw boom; });
    const gate = requireStepUp({}) as (req: Request, res: Response, next: AnyFn) => void;
    gate(mockReq({ user: { sub: 'service:platform', principalType: 'service' } as never }), mockRes(), next);
    await new Promise((r) => setImmediate(r));
    expect(next).toHaveBeenCalledTimes(2);
    expect(next).toHaveBeenLastCalledWith(boom);
  });
});
