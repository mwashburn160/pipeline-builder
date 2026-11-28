// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { ApiCore } from '../core';
import type { ApiResponse, RegistryTagList } from '@/types';

/**
 * The calls the always-mounted app shell makes (`_app`, the session and feature
 * providers, the idle guard, the unread badge), outside the auth domain. They
 * live in the session client (`../session-client`) with auth, so `_app`'s chunk
 * carries them and not the other ~20 domains.
 */
export function shellApi(core: ApiCore) {
  return {
    /**
     * POST /api/observability/client-vitals — one batch of real-user-monitoring
     * samples (src/lib/telemetry/web-vitals.ts builds them). Through the fetch
     * core like every session call, with `keepalive` so a batch sent as the
     * page is hidden outlives the page (a beacon would too, but cannot carry
     * the bearer header the endpoint requires). Fire-and-forget: a refusal is
     * swallowed, never surfaced. Returns `false` — nothing sent, the caller
     * keeps or drops the batch — when there is no session to send under.
     */
    sendClientTelemetry: (samples: readonly unknown[]): boolean => {
      if (!core.isAuthenticated()) return false;
      core.requestRaw('/api/observability/client-vitals', {
        method: 'POST',
        keepalive: true,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ samples }),
      }).catch(() => { /* telemetry must never surface to the user */ });
      return true;
    },

    getBillingConfig: async () => {
      return core.request<ApiResponse<{ enabled: boolean; provider: string }>>('/api/billing/config');
    },

    /** Get unread message count */
    getUnreadCount: async () => {
      return core.request<ApiResponse<{ count: number }>>('/api/messages/unread/count');
    },

    /** List all tags for one repository. `tags` may be null when the repo is empty. */
    listImageTags: async (name: string) => {
      return core.request<ApiResponse<RegistryTagList>>(
        `/api/images/${encodeURIComponent(name)}/tags`,
      );
    },
  };
}
