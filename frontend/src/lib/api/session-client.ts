// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { ApiCore } from './core';
import { authApi } from './domains/auth';
import { shellApi } from './domains/shell';

const core = new ApiCore();

/**
 * The api client as the always-mounted shell sees it: the core (session, token
 * refresh, request contract) plus the auth domain and the shell's few other
 * calls (`./domains/shell`). `_app`, `useAuth`, `useFeatures` and the idle
 * guard import THIS, so the first-load JS every route pays (sign-in included)
 * carries none of the other domains.
 *
 * It is the same object as `@/lib/api`'s `api`: that module adds every other
 * domain to this instance, so the session, listeners and token are one.
 */
export const sessionApi = Object.assign(core, authApi(core), shellApi(core));

export type SessionApi = typeof sessionApi;

export default sessionApi;
