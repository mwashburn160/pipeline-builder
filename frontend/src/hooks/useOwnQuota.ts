// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useCallback, useEffect, useRef, useState } from 'react';
import api from '@/lib/api';
import { useUnmountedRef } from '@/hooks/useUnmountedRef';
import type { DisplayedQuotaType, QuotaSummary, PlanTier } from '@/types';

/** One of the caller's own quotas, plus the tier it was read on. */
export interface OwnQuota {
  summary: QuotaSummary;
  /** The org's tier — a trial allowance and a tier gate both need it. */
  tier?: PlanTier;
}

/**
 * The org's own quota of one type for a surface that is about to spend it: read
 * ONCE when the surface opens and again each time an operation settles (`busy`
 * going true → false), so the "N left" line tracks what was just spent.
 *
 * Deliberately not polled — QuotaBanner already polls the same endpoint for the
 * page-wide notice, and a surface only needs to be right at the moment someone
 * is about to press the button.
 *
 * FAILS OPEN to `null` (nothing shown, nothing blocked): a quota read that
 * fails must not lock a control the server would have served. That rule is the
 * reason this is shared rather than written twice — the AI surfaces and the
 * build surfaces have to fail open the SAME way, and two copies of a fail-open
 * path is how one of them ends up failing closed.
 */
export function useOwnQuota(type: DisplayedQuotaType, busy = false): { quota: OwnQuota | null; loaded: boolean; refresh: () => void } {
  const [quota, setQuota] = useState<OwnQuota | null>(null);
  // The first read settled (answered or failed open): only then does `quota` say anything.
  const [loaded, setLoaded] = useState(false);
  const unmountedRef = useUnmountedRef();

  // Only the newest read may publish: the read from when the surface opened
  // must not land after the post-operation one with the pre-spend figure.
  const readGenRef = useRef(0);
  const refresh = useCallback(() => {
    const gen = ++readGenRef.current;
    const stale = () => unmountedRef.current || gen !== readGenRef.current;
    // An async IIFE, so a SYNCHRONOUS throw (a client missing the method) is
    // caught as well as a rejected promise.
    void (async () => {
      try {
        const q = (await api.getOwnQuotas()).data?.quota;
        if (stale()) return;
        const summary = q?.quotas?.[type];
        setQuota(summary ? { summary, tier: q?.tier } : null);
        setLoaded(true);
      } catch {
        // Fail open — see above. That includes dropping an earlier read: a
        // stale "0 left" kept past a failed re-read would go on locking the
        // control on a figure nobody can vouch for any more.
        if (!stale()) {
          setQuota(null);
          setLoaded(true);
        }
      }
    })();
  }, [type, unmountedRef]);

  useEffect(() => { refresh(); }, [refresh]);

  const wasBusy = useRef(busy);
  useEffect(() => {
    if (wasBusy.current && !busy) refresh();
    wasBusy.current = busy;
  }, [busy, refresh]);

  return { quota, loaded, refresh };
}
