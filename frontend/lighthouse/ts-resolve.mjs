// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Node resolve hook for running the e2e stub platform (e2e/support/*.ts) under
 * plain Node: those modules are written for Playwright's loader and import
 * each other WITHOUT an extension (`'../backend'`), which Node's ESM resolver
 * refuses. A relative specifier that does not resolve as written is retried
 * as `<specifier>.ts`; everything else resolves untouched. Node strips the
 * types itself.
 *
 *   node --import ./lighthouse/ts-resolve.mjs lighthouse/stub-server.ts
 */

import { registerHooks } from 'node:module';

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (err) {
      if (err?.code !== 'ERR_MODULE_NOT_FOUND' || !/^\.{1,2}\//.test(specifier)) throw err;
      return nextResolve(`${specifier}.ts`, context);
    }
  },
});
