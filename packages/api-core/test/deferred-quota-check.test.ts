// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { jest, describe, it, expect } from '@jest/globals';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { armDeferredQuotaCheck, runDeferredQuotaCheck } from '../src/middleware/deferred-quota-check.js';

const req = {} as Request;
const makeRes = () => ({ locals: {} }) as unknown as Response;

describe('runDeferredQuotaCheck', () => {
  it('is a plain next() when nothing was armed', () => {
    const next = jest.fn();
    runDeferredQuotaCheck(req, makeRes(), next as NextFunction);
    expect(next).toHaveBeenCalledWith();
  });

  it('runs the armed check once, emptying the slot', () => {
    const res = makeRes();
    const check = jest.fn((_q: Request, _s: Response, n: NextFunction) => n());
    armDeferredQuotaCheck(res, check as unknown as RequestHandler);
    const next = jest.fn();
    runDeferredQuotaCheck(req, res, next as NextFunction);
    runDeferredQuotaCheck(req, res, next as NextFunction);
    expect(check).toHaveBeenCalledTimes(1);
    expect(next).toHaveBeenCalledTimes(2);
  });

  it('forwards a rejected (async) check to next(err) instead of an unhandled rejection', async () => {
    const res = makeRes();
    const boom = new Error('check failed');
    armDeferredQuotaCheck(res, (async () => { throw boom; }) as unknown as RequestHandler);
    const next = jest.fn();
    runDeferredQuotaCheck(req, res, next as NextFunction);
    await new Promise((r) => setImmediate(r));
    expect(next).toHaveBeenCalledWith(boom);
  });
});
