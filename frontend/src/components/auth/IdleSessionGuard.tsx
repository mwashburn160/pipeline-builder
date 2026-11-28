// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useCallback, useEffect, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { useAuth } from '@/hooks/useAuth';
import api from '@/lib/api/session-client';
import { activityTracker } from '@/lib/session/activity';

/** How long before the idle deadline the warning shows. */
export const IDLE_WARNING_MS = 2 * 60_000;

/**
 * The warning dialog's module. The guard is mounted on every page, `_app`
 * included, but the dialog shows only to someone about to be signed out — so
 * its code (and the shared Modal's) is not in the first-load JS. It is fetched
 * once the deadline is within {@link PRELOAD_BEFORE_MS}, so the dialog is
 * already loaded when the warning window opens.
 */
const loadWarning = () => import('./IdleWarningDialog');
const IdleWarningDialog = dynamic(() => loadWarning().then((mod) => mod.IdleWarningDialog), {
  ssr: false,
  loading: () => null,
});

/** How long before the warning window the dialog's code is fetched. */
const PRELOAD_BEFORE_MS = IDLE_WARNING_MS + 60_000;

/** How often the guard re-reads the deadline (and the countdown ticks). */
const TICK_MS = 1000;

/** Least time between two activity reports, so a failing refresh is not retried every tick. */
const REPORT_RETRY_MS = 15_000;

/**
 * Signs an unattended interactive session out — in every tab — after its idle
 * timeout (`idleTimeoutMinutes`, the strictest of the platform ceiling and the
 * org's policy), warning first. Mounted once, by `_app`.
 *
 * The deadline is the later of the session's last activity as the SERVER
 * recorded it and the latest real input in any tab (`activityTracker`), plus
 * the timeout. Polling never moves it: requests are not input, and a polling
 * tab's refreshes are `passive`. Input the server has not heard about yet is
 * reported (a `user` refresh) by halfway to the server's deadline, so the
 * server never refuses a refresh the browser still thinks is in time.
 *
 * {@link IDLE_WARNING_MS} before the deadline a dialog counts down; ambient
 * input in this tab no longer counts then (the person answers it): "Stay
 * signed in" records activity and refreshes at once, "Sign out" signs out.
 * At the deadline the session is signed out with the inactivity reason, which
 * the API client broadcasts to the other tabs (whose own guards would reach
 * the same deadline anyway) and the sign-in page explains.
 */
export function IdleSessionGuard() {
  const { user, logout } = useAuth();
  const [remainingMs, setRemainingMs] = useState<number | null>(null);
  const lastReportRef = useRef(Number.NEGATIVE_INFINITY);
  const signingOutRef = useRef(false);
  const logoutRef = useRef(logout);
  logoutRef.current = logout;

  const signedIn = !!user;

  const tick = useCallback(() => {
    const idle = api.getSessionIdle();
    if (!idle || !api.isAuthenticated()) {
      setRemainingMs(null);
      return;
    }
    const now = Date.now();
    const timeoutMs = idle.idleTimeoutMinutes * 60_000;
    const lastActivity = activityTracker.lastActivityAt();

    // Keep the server's idle clock in step with input it has not been told of.
    if (lastActivity > idle.lastActiveAt && now - idle.lastActiveAt >= timeoutMs / 2
      && now - lastReportRef.current >= REPORT_RETRY_MS) {
      lastReportRef.current = now;
      void api.reportActivity().catch(() => undefined);
    }

    const deadline = Math.max(lastActivity, idle.lastActiveAt) + timeoutMs;
    const left = deadline - now;
    if (left <= PRELOAD_BEFORE_MS) loadWarning().catch(() => undefined);
    if (left <= 0) {
      setRemainingMs(null);
      // Once per session: the sign-out ends it (and this guard's run with it).
      if (signingOutRef.current) return;
      signingOutRef.current = true;
      void logoutRef.current({ reason: 'idle', idleTimeoutMinutes: idle.idleTimeoutMinutes }).catch(() => undefined);
      return;
    }
    setRemainingMs(left <= IDLE_WARNING_MS ? left : null);
  }, []);

  // Track input for as long as someone is signed in; re-evaluate on every
  // change of the idle state and every second.
  useEffect(() => {
    if (!signedIn) return;
    signingOutRef.current = false;
    const stopTracking = activityTracker.start();
    const unsubscribeIdle = api.onSessionIdleChange(tick);
    const unsubscribeActivity = activityTracker.subscribe(tick);
    const timer = setInterval(tick, TICK_MS);
    tick();
    return () => {
      clearInterval(timer);
      unsubscribeActivity();
      unsubscribeIdle();
      stopTracking();
      activityTracker.setSuspended(false);
    };
  }, [signedIn, tick]);

  const warning = remainingMs !== null;
  useEffect(() => {
    activityTracker.setSuspended(warning);
  }, [warning]);

  const staySignedIn = useCallback(() => {
    // Claimed first, so the tick the recorded activity triggers does not send
    // a second report of the same click.
    lastReportRef.current = Date.now();
    activityTracker.record();
    void api.reportActivity().catch(() => undefined);
    tick();
  }, [tick]);

  const signOut = useCallback(() => {
    setRemainingMs(null);
    void logoutRef.current().catch(() => undefined);
  }, []);

  if (!signedIn || remainingMs === null) return null;

  return <IdleWarningDialog remainingMs={remainingMs} onStay={staySignedIn} onSignOut={signOut} />;
}
