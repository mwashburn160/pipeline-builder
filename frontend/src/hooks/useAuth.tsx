import { createContext, useContext, useEffect, useState, useCallback, useMemo, useRef, ReactNode } from 'react';
import { useRouter } from 'next/router';
import { setPendingSignOut } from '@/lib/pending-sign-out';
import { forgetReturnPath, rememberReturnPath } from '@/lib/return-to';
import { AuthFactors, MfaNudgeState, SessionMfaPolicy, User, UserOrgMembership } from '@/types';
import api from '@/lib/api/session-client';
import { ApiError, MfaRequiredError, StepUpRequiredError } from '@/lib/api/errors';
import { clearAttachmentImageCache } from '@/lib/attachment-image-cache';
import { syncAdminConsoleCookie } from '@/lib/admin-console';
import { clearQueryCache } from '@/lib/query-cache';
import { isEnrolmentPendingSession } from '@/lib/enrolment-session';
import { setUnreadCount } from '@/lib/unread-count-store';
import { parseSignInReason, signInHref, type SignInReason } from '@/lib/sign-in-reason';
import { clearImageTagsCache } from './useImageTags';
import { resetTranscriptSession } from '@/components/ask/transcript-store';
import { useLoginActions, type LoginResult } from './internal/useLoginActions';

/**
 * Minimum gap between profile refreshes triggered by the tab becoming visible.
 *
 * Without it, alt-tabbing across a few windows, or a screen-share preview
 * flipping the tab, would cost a `/auth/profile` plus a `/user/organizations`
 * round trip on every `visibilitychange`. The refresh exists to catch
 * a token that expired while browser timers were throttled in the background —
 * a minute's granularity is ample for that, and the API client still refreshes
 * the token on demand before any request that needs one.
 */
const VISIBILITY_REFRESH_MIN_INTERVAL_MS = 60_000;

/**
 * {@link LoginResult} and the sign-in actions that produce it live in
 * `internal/useLoginActions`; re-exported here so the auth module stays the one
 * public entry point.
 */
export type { LoginResult };

/**
 * Auth context shape.
 *
 * Supports multi-org membership: `organizations` lists all orgs the user
 * belongs to (via UserOrganization), and `switchOrganization` swaps in an
 * access token scoped to a different org (calls `POST /auth/switch-org`; the
 * refresh cookie is untouched and renews into the new org).
 * After switching, `user.role` and `user.organizationId` reflect the new org.
 */
interface AuthContextType {
  user: User | null;
  /** All organizations the user belongs to, fetched from GET /user/organizations */
  organizations: UserOrgMembership[];
  /** The SESSION state is being established (initial restore, sign-out). Pages
   *  that pick a body from the auth state show a loader while it is set. */
  isLoading: boolean;
  /** A sign-in / registration submission is in flight — including its
   *  post-sign-in navigation. Sign-in forms disable themselves on this; it never
   *  swaps a page for a loader, so the form that must show an MFA prompt or an
   *  error stays mounted. Pages that redirect an authenticated visitor hold off
   *  while it is set, so the action's own destination wins. */
  isSubmitting: boolean;
  isAuthenticated: boolean;
  isInitialized: boolean;
  /** True while the session is a read-only sysadmin impersonation token
   *  (`impersonationReadOnly` claim). The backend rejects every non-GET request
   *  under such a token, so the UI must disable write affordances — see the
   *  `can()` gate in `useAuthGuard` and the ImpersonationBanner. */
  isReadOnly: boolean;
  /** Set when a profile refresh failed for a transient reason (network / 5xx)
   *  rather than a genuine 401. The prior user is kept; callers can retry
   *  via `refreshUser`. Cleared on the next successful refresh. */
  authError: Error | null;
  /** Sign in with a password. Resolves to `{ status: 'complete' }` when the
   *  session is open, or `{ status: 'mfa_required', … }` when the account has an
   *  authenticator app — the caller then collects a code and calls
   *  `completeMfaLogin`. Callers that ignore the result simply don't sign in an
   *  MFA account, never sign one in halfway. */
  login: (email: string, password: string, opts?: { redirect?: boolean }) => Promise<LoginResult>;
  /** Second leg of a password sign-in: exchange the challenge plus a code (from
   *  the app, or a recovery code) for the session. */
  completeMfaLogin: (challengeId: string, code: string, opts?: { redirect?: boolean }) => Promise<LoginResult>;
  /** Last leg of a sign-in whose password no longer meets the org policy: the
   *  challenge plus a compliant NEW password → the session. */
  completeRequiredPasswordChange: (challengeId: string, newPassword: string, opts?: { redirect?: boolean }) => Promise<LoginResult>;
  /** Sign in with a passkey. `autofill` runs the ceremony as browser
   *  "conditional UI" — it waits silently in the sign-in field's dropdown
   *  instead of opening a prompt. Post-sign-in handling (profile refresh,
   *  redirect) is identical to `login`. */
  loginWithPasskey: (opts?: { autofill?: boolean; redirect?: boolean }) => Promise<void>;
  /** With an `invitationToken`, the registration joins that org server-side
   *  (the invitation is accepted in the same transaction; no separate accept). */
  register: (username: string, email: string, password: string, organizationName?: string, planId?: string, opts?: { redirect?: boolean; invitationToken?: string }) => Promise<void>;
  /**
   * Sign out and go to the sign-in page. `reason` is shown there (e.g. the
   * org-switch prompt's "this organization requires a fresh sign-in").
   */
  logout: (opts?: { reason?: SignInReason; idleTimeoutMinutes?: number }) => Promise<void>;
  refreshUser: (opts?: { force?: boolean }) => Promise<void>;
  /** Switch active organization. Re-issues tokens and refreshes user profile with the new org's role. */
  switchOrganization: (orgId: string) => Promise<void>;
  /** Optimistically clear the local `needsOnboarding` flag after the onboarding
   *  endpoint succeeds — so the auth guard won't bounce the user back to the
   *  onboarding screen if the follow-up profile refresh transiently fails. */
  markOnboardingComplete: () => void;
}

/** Raw user shape from the backend (may use _id/sub instead of id) */
interface RawUserData {
  id?: string;
  sub?: string;
  _id?: { toString(): string };
  username: string;
  email: string;
  role: string;
  organizationId?: string;
  organizationName?: string;
  isSuperAdmin?: boolean;
  isEmailVerified?: boolean;
  needsOnboarding?: boolean;
  tier?: string;
  features?: string[];
  permissions?: string[];
  featureOverrides?: Record<string, boolean>;
  /** The active org's two-factor requirement, when it has one. */
  mfaPolicy?: SessionMfaPolicy;
  /** Which factors the account holds. Read by the security posture strip, the
   *  step-up modal and the password-only prompt. */
  authFactors?: AuthFactors;
  /** "Not now" / "don't ask again" for that prompt; only ever sent for an
   *  account with no factor. */
  mfaNudge?: MfaNudgeState;
  createdAt?: string;
  updatedAt?: string;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

/**
 * Keep the previous value when the new one is structurally identical.
 *
 * The profile is re-fetched on every tab refocus. Handing consumers a NEW but
 * equal object would re-run every effect keyed on it — resetting forms the user
 * is typing in and reloading whole pages — for a profile that didn't change.
 */
function keepIfUnchanged<T>(prev: T, next: T): T {
  return JSON.stringify(prev) === JSON.stringify(next) ? prev : next;
}

/**
 * Drop per-session client caches so nothing leaks into the next session/org.
 *
 * `clearQueryCache` is the tenant boundary for the shared read cache: it empties
 * every entry AND bumps a generation so a request already in flight under the
 * previous org cannot land in the next one's cache. This is what makes it safe
 * for the app shell to stop remounting the whole page subtree on navigation —
 * the reset is now explicit instead of a side effect of a re-key.
 */
function clearSessionCaches(): void {
  clearAttachmentImageCache();
  clearQueryCache();
  clearImageTagsCache();
  // The Ask transcript is the previous identity's conversation.
  resetTranscriptSession();
  // The badge is the previous identity's count until the next poll otherwise.
  setUnreadCount(0);
}

/**
 * `deferInit`: restore the session once the browser is idle instead of during
 * mount. For the public directory pages, whose first job is to render the
 * server HTML — a signed-in viewer's header just swaps in a moment later.
 * Read on first mount only.
 */
export function AuthProvider({ children, deferInit = false }: { children: ReactNode; deferInit?: boolean }) {
  const [user, setUser] = useState<User | null>(null);
  const [organizations, setOrganizations] = useState<UserOrgMembership[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isInitialized, setIsInitialized] = useState(false);
  const [authError, setAuthError] = useState<Error | null>(null);
  const router = useRouter();
  // Single-flight guard: coalesce concurrent refreshes (e.g. a tab-focus storm)
  // into one in-flight request. This both avoids redundant profile fetches and
  // prevents a late-resolving stale response from clobbering a newer one.
  const refreshInFlightRef = useRef<Promise<void> | null>(null);
  const refreshGenRef = useRef(0);
  /** Epoch ms of the last tab-focus-triggered refresh (see the throttle below). */
  const lastVisibilityRefreshRef = useRef(0);
  /**
   * Abandon any profile refresh still in flight, at the point the session ends.
   * Its request went out under the token that was just discarded, and a late
   * 200 would otherwise put the signed-out user back into `user` — a header and
   * dashboard for a session that no longer has a token. Also frees the
   * coalescing slot, so the next sign-in's refresh is not folded into it.
   */
  const abandonInFlightRefresh = useCallback(() => {
    refreshGenRef.current += 1;
    refreshInFlightRef.current = null;
  }, []);

  /**
   * Refresh user profile from API
   * Uses useCallback to maintain stable reference
   */
  const refreshUser = useCallback(async (opts?: { force?: boolean }) => {
    // `force` bypasses coalescing so a caller that just changed identity (e.g.
    // switchOrganization swapped the token) gets a FRESH fetch instead of the
    // in-flight one that ran under the previous token.
    if (!opts?.force && refreshInFlightRef.current) return refreshInFlightRef.current;
    // Generation guard: only the LATEST refresh may apply its result. A stale
    // in-flight refresh (older token / pre-switch) that resolves late is
    // discarded, so it can't clobber the newer identity's profile.
    const gen = ++refreshGenRef.current;
    const run = (async () => {
    try {
      if (api.isAuthenticated()) {
        const response = await api.getProfile();
        if (gen !== refreshGenRef.current) return; // superseded by a newer refresh

        const rawUser = response.data?.user as RawUserData | undefined;

        if (response.success && rawUser) {
          // Normalize user data - backend uses _id/sub, frontend uses id
          const userData: User = {
            id: rawUser.id || rawUser.sub || rawUser._id?.toString() || '',
            username: rawUser.username,
            email: rawUser.email,
            role: rawUser.role as User['role'],
            organizationId: rawUser.organizationId,
            organizationName: rawUser.organizationName,
            // Sysadmin claim from the JWT — gates sysadmin-only routes
            // (Registry, Build Queue, All Users, etc.) via isSystemAdmin().
            isSuperAdmin: rawUser.isSuperAdmin === true,
            isEmailVerified: rawUser.isEmailVerified ?? false,
            needsOnboarding: rawUser.needsOnboarding === true,
            tier: rawUser.tier as User['tier'],
            features: rawUser.features,
            permissions: rawUser.permissions,
            featureOverrides: rawUser.featureOverrides,
            // Drives the MFA banner. Only present when the org requires it, so
            // the field is simply absent for everyone else.
            ...(rawUser.mfaPolicy ? { mfaPolicy: rawUser.mfaPolicy } : {}),
            // The account's own factors, and whether it has asked us to stop
            // offering to add one. Both drive the password-only prompt (and
            // `authFactors` the security posture strip, which read it off the
            // context and therefore showed nothing until it was carried here).
            ...(rawUser.authFactors ? { authFactors: rawUser.authFactors } : {}),
            ...(rawUser.mfaNudge ? { mfaNudge: rawUser.mfaNudge } : {}),
            createdAt: rawUser.createdAt,
            updatedAt: rawUser.updatedAt,
          };
          
          setUser((prev) => keepIfUnchanged(prev, userData));
          setAuthError(null);
          // Set organization ID for API requests
          if (userData.organizationId) {
            api.setOrganizationId(userData.organizationId);
          }
          // Profile endpoint never returns `organizations`; fetch separately —
          // except for an enrolment-only session (bootstrap admin with no
          // factor yet), which platform refuses everything but enrolment with a
          // 403. Asking anyway only adds a failure to the console the person
          // can do nothing about until they enrol.
          if (isEnrolmentPendingSession()) {
            setOrganizations((prev) => (prev.length === 0 ? prev : []));
            return;
          }
          try {
            const orgRes = await api.getUserOrganizations();
            if (gen !== refreshGenRef.current) return; // superseded while the list loaded
            const orgs = (orgRes.data?.organizations || []).map(o => ({
              id: o.organizationId,
              name: o.organizationName,
              slug: o.slug,
              role: o.role as UserOrgMembership['role'],
              parentOrgId: o.parentOrgId,
              parentOrgName: o.parentOrgName,
              ...(o.viaAncestor ? { viaAncestor: true } : {}),
              tier: o.tier as UserOrgMembership['tier'],
              childOrgCount: o.childOrgCount,
              // The Roles the person actually holds there — what the switcher
              // labels each row with, in place of the coarse `role` word.
              roleNames: o.roleNames,
              ...(o.requiresMfa ? { requiresMfa: true } : {}),
              ...(o.billingSetupRefused ? { billingSetupRefused: o.billingSetupRefused } : {}),
            }));
            setOrganizations((prev) => keepIfUnchanged(prev, orgs));
          } catch {
            if (gen !== refreshGenRef.current) return;
            setOrganizations((prev) => (prev.length === 0 ? prev : []));
          }
          return;
        }
        // Authenticated request returned an unexpected non-success envelope
        // (no user, but a 2xx). Treat as an invalid session.
        setUser(null);
        setAuthError(null);
        return;
      }
      // No token at all — genuinely signed out.
      setUser(null);
      setAuthError(null);
    } catch (err) {
      if (gen !== refreshGenRef.current) return; // superseded — don't apply stale error state
      // Only sign the user out on a genuine auth failure (401 — token expired
      // or revoked). A network blip or 5xx is transient: keep the current user
      // and surface a retryable error instead of silently logging them out.
      // (The api client already fires `onSessionExpired` when a refresh truly
      // fails, which clears state + redirects; this catch must not double as a
      // logout for every transient error.)
      // MfaRequiredError / StepUpRequiredError are 401s too, but the session is
      // live — it needs a stronger factor, which the api client prompts for.
      const needsFactor = err instanceof MfaRequiredError || err instanceof StepUpRequiredError;
      if (err instanceof ApiError && err.statusCode === 401 && !needsFactor) {
        setUser(null);
        setAuthError(null);
      } else {
        setAuthError(err instanceof Error ? err : new Error('Failed to refresh session'));
      }
    }
    })();
    refreshInFlightRef.current = run;
    // Only clear the shared slot if it still points at THIS run (a concurrent
    // forced refresh may have replaced it).
    try { await run; } finally { if (refreshInFlightRef.current === run) refreshInFlightRef.current = null; }
  }, []);

  /**
   * Initialize auth state on mount
   */
  const deferInitRef = useRef(deferInit);
  useEffect(() => {
    let cancelled = false;
    const init = async () => {
      if (cancelled) return;
      setIsLoading(true);
      // The access token lives in memory only, so every page load starts with
      // none. The session itself survives in the HttpOnly refresh cookie —
      // trade it for an access token before concluding "signed out".
      // A restore that THROWS (rather than resolving false) must still settle
      // the session state, or every guarded page sits behind its loader for
      // good. The visitor is then simply treated as signed out.
      try {
        await api.restoreSession();
      } catch {
        /* no access token was restored */
      }
      await refreshUser();
      setIsLoading(false);
      setIsInitialized(true);
    };
    if (!deferInitRef.current) {
      void init();
      return () => { cancelled = true; };
    }
    const w = window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number; cancelIdleCallback?: (h: number) => void };
    if (w.requestIdleCallback) {
      const handle = w.requestIdleCallback(() => { void init(); }, { timeout: 2_000 });
      return () => { cancelled = true; w.cancelIdleCallback?.(handle); };
    }
    const timer = setTimeout(() => { void init(); }, 200);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [refreshUser]);

  /**
   * Re-check token freshness when the tab becomes visible again.
   * Browser timers are throttled in background tabs, so the scheduled
   * proactive refresh may not have fired while the user was away.
   *
   * Throttled to {@link VISIBILITY_REFRESH_MIN_INTERVAL_MS}: a person moving
   * between two windows fires this event several times a minute, and each one
   * cost two requests for a profile that cannot have changed in the interval.
   */
  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState !== 'visible' || !api.isAuthenticated()) return;
      const now = Date.now();
      if (now - lastVisibilityRefreshRef.current < VISIBILITY_REFRESH_MIN_INTERVAL_MS) return;
      lastVisibilityRefreshRef.current = now;
      void refreshUser();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, [refreshUser]);

  /**
   * The operator-console cookie follows the access token: re-written when it
   * rotates, dropped on sign-out, org switch or impersonation (no-op unless a
   * console was opened — see lib/admin-console).
   */
  useEffect(() => api.onAccessTokenChange(syncAdminConsoleCookie), []);

  /**
   * A sibling tab switched org: its token (now this tab's) names the new org,
   * so drop the previous org's caches and reload the profile under it — the
   * same two steps `switchOrganization` takes for this tab's own switch.
   */
  useEffect(() => api.onOrganizationChange(() => {
    clearSessionCaches();
    void refreshUser({ force: true });
  }), [refreshUser]);

  /**
   * This tab's session became SOMEONE ELSE's in place — an impersonation
   * started (`api.startImpersonation`). Its token lives in memory only, so this
   * cannot be a page load (which would discard it): drop the previous
   * identity's caches, load the new profile, and land on the dashboard. The
   * page shell re-keys on the user, so nothing rendered for the operator
   * survives the switch.
   */
  useEffect(() => api.onIdentityChange(() => {
    abandonInFlightRefresh();
    clearSessionCaches();
    void refreshUser({ force: true });
    void router.push('/dashboard');
  }), [router, refreshUser, abandonInFlightRefresh]);

  /**
   * Handle session expiry — API client fires this when refresh fails.
   * Redirects to login page and clears local state.
   */
  useEffect(() => {
    return api.onSessionExpired((reason, detail) => {
      // A session that ran its course (maximum age / idle timeout) says so in
      // plain words; any other rejection keeps the generic notice.
      // An inactivity sign-out (here or in another tab) says how long it was.
      const target = reason === 'idle' ? signInHref('idle', { minutes: detail?.idleTimeoutMinutes })
        : reason === 'session-expired' ? signInHref('session-expired') : '/?expired=1';
      // Recorded BEFORE `user` clears: the guarded page's bounce reads it and
      // goes here too, instead of racing this push to a bare '/'.
      setPendingSignOut(target);
      abandonInFlightRefresh();
      clearSessionCaches();
      setUser(null);
      setOrganizations([]);
      // Remember where they were so signing back in returns them there.
      rememberReturnPath(router.asPath);
      void router.push(target);
    });
  }, [router, abandonInFlightRefresh]);

  // The five ways a session gets opened (password, MFA completion, forced
  // password change, passkey, registration). They share only `refreshUser`,
  // `setIsSubmitting` and the redirect, so they live beside the provider rather
  // than inside it.
  const { login, completeMfaLogin, completeRequiredPasswordChange, loginWithPasskey, register } =
    useLoginActions({ refreshUser, setIsSubmitting, router });

  /**
   * Switch active organization — swaps in the new org's access token and
   * refreshes the user profile.
   */
  const switchOrganization = useCallback(async (orgId: string) => {
    await api.switchOrganization(orgId);
    // Drop the previous org's cached plugins/attachments before loading the new
    // org's profile — the module-level caches would otherwise leak Org A's data
    // into the Org B session.
    clearSessionCaches();
    // Force a fresh, non-coalesced refresh under the NEW org's token — a refresh
    // already in flight under the previous token must not satisfy this reload.
    await refreshUser({ force: true });
  }, [refreshUser]);

  const markOnboardingComplete = useCallback(() => {
    setUser((u) => (u ? { ...u, needsOnboarding: false } : u));
  }, []);

  /**
   * Logout user
   */
  const logout = useCallback(async (opts?: { reason?: SignInReason; idleTimeoutMinutes?: number }) => {
    // Parsed, not trusted: `logout` is also wired straight to click handlers,
    // which hand it the event.
    const reason = parseSignInReason(opts?.reason);
    const idleTimeoutMinutes = reason === 'idle' && typeof opts?.idleTimeoutMinutes === 'number' ? opts.idleTimeoutMinutes : undefined;
    // An inactivity sign-out is not a choice: like an expiry, it keeps the page
    // to come back to after signing in again.
    if (reason === 'idle') rememberReturnPath(router.asPath);
    setIsLoading(true);

    try {
      // The idle reason travels to every other tab with the sign-out broadcast.
      await (reason === 'idle' ? api.logout({ reason: 'idle', ...(idleTimeoutMinutes !== undefined ? { idleTimeoutMinutes } : {}) }) : api.logout());
    } catch {
      // The server call failed (network, 5xx), but the tokens are already
      // cleared locally (`api.logout` always does that). The sign-out
      // happened: resolve, rather than reject into a click handler.
    } finally {
      // Navigate to landing page. A deliberate sign-out returns nowhere: the
      // auth guard remembers the page it bounces from as `user` clears, so the
      // remembered path is dropped once the navigation has happened.
      const target = reason ? signInHref(reason, { minutes: idleTimeoutMinutes }) : '/';
      // Recorded BEFORE `user` clears: the guarded page's own bounce reads it
      // and goes here too — otherwise its later `replace('/')` wins the race
      // and the reason (`?reason=idle&minutes=N`) is lost.
      setPendingSignOut(target);
      abandonInFlightRefresh();
      clearSessionCaches();
      setUser(null);
      setOrganizations([]);
      setIsLoading(false);
      const pushed = Promise.resolve(router.push(target));
      if (reason !== 'idle') void pushed.finally(forgetReturnPath);
    }
  }, [router, abandonInFlightRefresh]);

  // Derived from the current access token's `impersonationReadOnly` claim.
  //
  // Held in STATE, not read from the client at render time. The token lives in
  // the api client, which React cannot observe: a render that happened to run
  // before the token was adopted (or after a sibling tab's broadcast swapped it)
  // kept its stale answer until something unrelated re-rendered the provider.
  // Reading it during render was also a server/client hydration hazard — the
  // server never has a token, the browser restores one before the first paint. Syncing in an effect keyed on the profile covers
  // every path that can change it: init, sign-in, org switch (this tab's or a
  // sibling's), and stop-impersonation all refresh the profile.
  const [isReadOnly, setIsReadOnly] = useState(false);
  useEffect(() => {
    setIsReadOnly(api.isImpersonating());
  }, [user, isInitialized]);

  // Memoized so a provider re-render with nothing changed doesn't hand every
  // consumer a new context object (and re-run their effects).
  const value = useMemo<AuthContextType>(() => ({
    user,
    organizations,
    isLoading,
    isSubmitting,
    isAuthenticated: !!user,
    isInitialized,
    isReadOnly,
    authError,
    login,
    completeMfaLogin,
    completeRequiredPasswordChange,
    loginWithPasskey,
    register,
    logout,
    refreshUser,
    switchOrganization,
    markOnboardingComplete,
  }), [user, organizations, isLoading, isSubmitting, isInitialized, isReadOnly, authError, login, completeMfaLogin, completeRequiredPasswordChange, loginWithPasskey, register, logout, refreshUser, switchOrganization, markOnboardingComplete]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

/**
 * Hook to access auth context
 */
export function useAuth() {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}
