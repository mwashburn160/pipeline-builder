import { useState, useEffect, useRef } from 'react';
import Head from 'next/head';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { Menu, X, Bell, Search, Sparkles } from 'lucide-react';
import { useAuthGuard } from '@/hooks/useAuthGuard';
import { useFeatureGate } from '@/hooks/useFeatureGate';
import { useFeatures } from '@/hooks/useFeatures';
import { useDialogBehavior } from '@/hooks/useDialogBehavior';
import { useDarkMode } from '@/hooks/useDarkMode';
import { useSidebarState } from '@/hooks/useSidebarState';
import { usePendingMarketplaceClaim } from '@/hooks/usePendingMarketplaceClaim';
import { Sidebar } from './Sidebar';
import { AvatarMenu } from './AvatarMenu';
import { HelpMenu } from './HelpMenu';
import { Breadcrumb, type BreadcrumbItem } from './Breadcrumb';
import { CommandPalette } from './CommandPalette';
import { OrgSwitcher } from './OrgSwitcher';
import { LoadingPage } from './Loading';
import { QuotaBanner, QuotaExceededNotice } from './QuotaBanner';
import { ImpersonationBanner } from './ImpersonationBanner';
import { AuthErrorBanner } from './AuthErrorBanner';
import { MfaEnrolmentNudge } from './MfaEnrolmentNudge';
import { MfaRequiredBanner } from './MfaRequiredBanner';
import { SetupGuidePopup } from '@/components/onboarding/SetupGuidePopup';
import { ErrorBoundary, ErrorBoundaryRoute } from '../ErrorBoundary';
import { KeyboardShortcuts } from './KeyboardShortcuts';
import { FeatureLockedAction } from './FeatureLock';
import { useToast } from './Toast';
import { formatError } from '@/lib/constants';
import { StepUpRequiredError } from '@/lib/api/errors';
import { POLL_INTERVAL } from '@/hooks/useMessages';
import { usePolling } from '@/hooks/usePolling';
import { pollUnreadCount, useUnreadCount } from '@/lib/unread-count-store';
import { isEnrolmentPendingSession } from '@/lib/enrolment-session';
import { preloadWhenIdle } from '@/lib/preload';
import { StepUpModal } from '@/components/admin/StepUpModal';

interface DashboardLayoutProps {
  title: string;
  children: React.ReactNode;
  titleExtra?: React.ReactNode;
  actions?: React.ReactNode;
  maxWidth?: '3xl' | '4xl' | '7xl';
  mainClassName?: string;
  breadcrumbs?: BreadcrumbItem[];
  subtitle?: React.ReactNode;
}

// The overlays below only ever open on demand, so they load as their own chunks
// the first time they're needed instead of riding along on every dashboard
// route: the Ask panel and the MFA-refusal dialog here, and the step-up dialog
// (`StepUpModal` is itself a `next/dynamic` wrapper, shared with every call
// site). Nothing can be lost while a chunk loads: the step-up REQUEST lives in
// this layout's state (set by the always-mounted `step-up-required` listener
// below) and the dialog renders from that state as soon as its code arrives,
// `retry` and all. The step-up module is also preloaded once the browser is
// idle, since a refusal can arrive mid-action on any page.
const loadStepUpDialog = () => import('@/components/admin/StepUpDialog');
const MfaRequiredDialog = dynamic(
  () => import('./MfaRequiredDialog').then((mod) => mod.MfaRequiredDialog),
  { ssr: false, loading: () => null },
);
const AskPanel = dynamic(
  () => import('@/components/ask/AskPanel').then((mod) => mod.AskPanel),
  { ssr: false, loading: () => null },
);

const maxWidthClasses = {
  '3xl': 'max-w-3xl',
  '4xl': 'max-w-4xl',
  '7xl': 'max-w-7xl',
};

/** The dashboard shell: sidebar, top bar, banners, the page header and the global overlays. */
export function DashboardLayout({
  title,
  children,
  titleExtra,
  actions,
  maxWidth = '7xl',
  mainClassName = '',
  breadcrumbs,
  subtitle,
}: DashboardLayoutProps) {
  const { user, isReady, isSuperAdmin, isAdmin, logout, can } = useAuthGuard();
  const toast = useToast();
  // Ask rides the ai_generation entitlement (the ask-agent service enforces it too).
  const askGate = useFeatureGate('ai_generation');
  // On a `help-topics` deployment the drawer shows DOCS — no model is called and
  // no AI entitlement applies. Gating the launcher on ai_generation there sold an
  // upsell for an assistant the deployment does not run, AND left the help topics
  // the mode exists to provide unreachable for anyone without the entitlement.
  const { askUiMode } = useFeatures();
  const askIsHelpOnly = askUiMode === 'help-topics';
  const featuresLoaded = askGate.isLoaded;
  // Finish an in-flight AWS Marketplace registration wherever the purchaser
  // lands, not only on /dashboard.
  //
  // This used to be mounted on pages/dashboard/index.tsx alone, which assumed
  // sign-up ends there. It does not: `register` routes to a saved return path,
  // or to passkey enrolment for a session that must enrol first. A purchaser
  // taken to either one never ran the claim, and the stash is good for only 30
  // minutes (the cookie max-age AND the server-side pending TTL), after which
  // they must go back to AWS and click "Set up your account" again — having
  // already paid.
  //
  // The layout is the right scope rather than _app: every dashboard page
  // renders it, including while the MFA enrolment nudge is up, so any landing
  // inside the authenticated shell claims. It deliberately does NOT cover
  // /marketplace/register itself, which renders its own card — there the
  // purchaser clicks "Link to <org>" explicitly, and binding a subscription to
  // an org should stay an explicit act rather than firing from a mount.
  //
  // Only a viewer holding `billing:manage` (and not in a read-only session)
  // claims; anyone else leaves the stash for someone who can.
  //
  // Cheap on every other page: the hook reads one storage key and returns.
  usePendingMarketplaceClaim(isReady && !!user, can);

  const { isDark, toggle } = useDarkMode();
  const { mobileOpen, toggleMobile, closeMobile, collapsed, toggleCollapsed } = useSidebarState();
  const router = useRouter();
  // Shared with useMessages: on the messages page the count arrives over SSE and
  // the badge follows it directly; elsewhere the layout polls for it.
  const { unreadCount, hasLiveSource } = useUnreadCount();
  const [askOpen, setAskOpen] = useState(false);
  const cmdkRef = useRef<() => void>(null);
  const mobileDrawerRef = useRef<HTMLDivElement>(null);

  useEffect(() => preloadWhenIdle(loadStepUpDialog), []);

  // Global catch-all for stale step-up tokens. When a destructive API
  // call returns 401 STEP_UP_REQUIRED / INVALID / MISMATCH, the api
  // client throws StepUpRequiredError AND dispatches `step-up-required`
  // carrying a `retry` that replays the identical request with a fresh
  // token. We surface a modal here so a stale tab gets a clear re-prompt
  // instead of a confusing generic "Authentication required" toast — and
  // then FINISH THE ACTION. Re-verifying and doing nothing left the person
  // to guess which control had failed; the refusal happened before the
  // server acted, so replaying it is safe.
  const [stepUpFallback, setStepUpFallback] = useState<{
    message: string;
    code: string;
    retry?: (stepUpToken: string) => Promise<unknown>;
    /** Tells the refused call's `resume` promise the dialog closed unconfirmed. */
    cancel?: () => void;
  } | null>(null);
  const [resuming, setResuming] = useState(false);
  const pendingStepUpRef = useRef<typeof stepUpFallback>(null);
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent).detail as {
        message?: string;
        code?: string;
        retry?: (stepUpToken: string) => Promise<unknown>;
        cancel?: () => void;
      };
      // Claim it: the api client attaches the replay to the refusal it throws
      // only when a dialog is actually going to offer one.
      e.preventDefault();
      const next = {
        message: detail?.message || 'Step-up confirmation required',
        code: detail?.code || 'STEP_UP_REQUIRED',
        ...(detail?.retry ? { retry: detail.retry } : {}),
        ...(detail?.cancel ? { cancel: detail.cancel } : {}),
      };
      // A newer refusal replaces a pending one; the one it replaces will not
      // be resumed, so its caller hears that now rather than never.
      pendingStepUpRef.current?.cancel?.();
      pendingStepUpRef.current = next;
      setStepUpFallback(next);
    };
    window.addEventListener('step-up-required', handler);
    return () => window.removeEventListener('step-up-required', handler);
  }, []);

  /** Re-run the refused request with the fresh token, and say how it went. */
  const resumeStepUpAction = async (stepUpToken: string) => {
    const retry = stepUpFallback?.retry;
    if (!retry) return; // The dialog has already said it can't be resumed.
    setResuming(true);
    try {
      await retry(stepUpToken);
      toast.success('Confirmed — the action completed.');
    } catch (err) {
      // A SECOND step-up refusal re-opens this dialog through the same event —
      // that dialog is the message. Anything else: the server's wording.
      if (!(err instanceof StepUpRequiredError)) {
        toast.error(formatError(err, 'The action could not be completed. Try it again.'));
      }
    } finally {
      setResuming(false);
    }
  };

  /** Close THIS request's dialog — never a newer one that replaced it meanwhile. */
  const closeStepUpFallback = (request: NonNullable<typeof stepUpFallback>) => {
    request.cancel?.();
    if (pendingStepUpRef.current === request) pendingStepUpRef.current = null;
    setStepUpFallback((cur) => (cur === request ? null : cur));
  };

  // Global catch-all for an MFA refusal. A route answered 401 MFA_REQUIRED
  // (the session is single-factor) or REAUTH_REQUIRED (it is strong but stale).
  // Neither is an expired session, so the api client neither refreshes nor signs
  // the person out — it dispatches `mfa-required` and we explain what happened
  // and point at enrolment. Without this the request would surface as a bare
  // "Unauthorized" toast on a session that is, in every other respect, fine.
  const [mfaPrompt, setMfaPrompt] = useState<{ message: string; code: string } | null>(null);
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent).detail as { message?: string; code?: string };
      setMfaPrompt({
        message: detail?.message || 'This action requires two-factor authentication',
        code: detail?.code || 'MFA_REQUIRED',
      });
    };
    window.addEventListener('mfa-required', handler);
    return () => window.removeEventListener('mfa-required', handler);
  }, []);

  // An enrolment-limited bootstrap session is refused every one of these
  // (403 MFA_ENROLLMENT_REQUIRED), so polling only fills the console with
  // failures the viewer can do nothing about until they enrol a factor.
  const enrolmentLimited = isEnrolmentPendingSession();
  usePolling(pollUnreadCount, POLL_INTERVAL, { enabled: !hasLiveSource && !enrolmentLimited });

  // Mobile drawer: a fixed overlay with no native dialog semantics, so it gets
  // the same shared overlay behaviour as Modal/SideDrawer — focus moves in, Tab
  // stays inside, Escape closes, the page behind can't scroll, and focus returns
  // to the hamburger on close.
  useDialogBehavior({ panelRef: mobileDrawerRef, onClose: closeMobile, active: mobileOpen });

  // The drawer is `lg:hidden`: widened past `lg` (a tablet rotated to
  // landscape) it vanishes behind the desktop sidebar while still open —
  // trapping Tab and locking page scroll. Close it at that breakpoint.
  useEffect(() => {
    if (!mobileOpen || typeof window.matchMedia !== 'function') return;
    const desktop = window.matchMedia('(min-width: 1024px)');
    if (desktop.matches) { closeMobile(); return; }
    const onChange = (e: { matches: boolean }) => { if (e.matches) closeMobile(); };
    desktop.addEventListener('change', onChange);
    return () => desktop.removeEventListener('change', onChange);
  }, [mobileOpen, closeMobile]);

  if (!isReady || !user || !featuresLoaded) return <LoadingPage />;

  const sidebarWidth = collapsed ? 'lg:w-16' : 'lg:w-64';
  const contentMargin = collapsed ? 'lg:ml-16' : 'lg:ml-64';

  const sidebarProps = {
    isSuperAdmin,
    isAdmin,
    user,
    unreadCount,
    // The URL as shown, query included: a row may name one tab of a page
    // (Org settings is `/dashboard/settings?tab=organization`).
    currentPath: router.asPath,
  };

  return (
    // Every error boundary in the shell and the page reports under this route
    // PATTERN (`/dashboard/pipelines/[id]`), never the concrete path.
    <ErrorBoundaryRoute route={router.pathname}>
      <Head>
        <title>{title} - Pipeline Builder</title>
      </Head>
      <div className="min-h-screen bg-canvas transition-colors flex">
        {/* Skip link — first tab stop; jumps keyboard/AT users past the nav
            straight to page content. Visually hidden until focused. */}
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-[60] focus:px-3 focus:py-2 focus:rounded-lg focus:bg-brand-solid focus:text-white focus:shadow-lg"
        >
          Skip to content
        </a>
        {/* Desktop sidebar */}
        <div className={`hidden lg:flex ${sidebarWidth} lg:flex-shrink-0 lg:fixed lg:inset-y-0 transition-all duration-200`}>
          <Sidebar {...sidebarProps} collapsed={collapsed} onToggleCollapsed={toggleCollapsed} />
        </div>

        {/* Mobile sidebar overlay */}
        {mobileOpen && (
          <>
            <div
              className="overlay-fade-in fixed inset-0 bg-black/50 backdrop-blur-sm z-40 lg:hidden"
              onClick={closeMobile}
              role="presentation"
            />
            <div
              ref={mobileDrawerRef}
              className="drawer-slide-in fixed inset-y-0 left-0 w-64 z-50 lg:hidden"
              role="dialog"
              aria-modal="true"
              aria-label="Navigation menu"
            >
              <Sidebar {...sidebarProps} />
              <button
                type="button"
                onClick={closeMobile}
                className="absolute top-2 right-[-52px] p-3 rounded-lg bg-surface/90 text-fg-muted hover:text-fg shadow-lg"
                aria-label="Close sidebar"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
          </>
        )}

        {/* Main content area */}
        <div className={`flex-1 flex flex-col min-w-0 ${contentMargin} transition-all duration-200`}>
          {/* Slim top bar + impersonation banner: ONE sticky stack, so the
              banner rides under the header instead of both pinning to top:0
              and overlapping on scroll. */}
          <div className="sticky top-0 z-30">
          {/* GLOBAL bar: which org you are in, and the three things reachable
              from every page (search, messages, Ask). The page's own identity —
              title, description, actions — is NOT here; it moved into the page
              header below, where a title can be a real 24px heading instead of
              a truncated line competing with the org pill for width. */}
          <header className="bg-surface/90 backdrop-blur-sm border-b border-default">
            <div className="px-4 sm:px-6 lg:px-8 h-12 flex justify-between items-center gap-2">
              {/* min-w-0 + flex-1 let the org pill shrink (truncate) on a phone
                  rather than push the right-hand controls off-screen. */}
              <div className="flex items-center gap-2 min-w-0 flex-1">
                <button
                  type="button"
                  onClick={toggleMobile}
                  className="lg:hidden shrink-0 p-1.5 max-sm:p-3 rounded-lg text-fg-muted hover:text-fg hover:bg-surface-muted transition-colors"
                  aria-label="Open menu"
                >
                  <Menu className="w-5 h-5" />
                </button>
                {/* Organization / team context — top-left anchor, visible on
                    every page. Becomes an interactive switcher at 2+ orgs. */}
                <OrgSwitcher variant="header" className="min-w-0 shrink" />
              </div>
              <div className="flex items-center gap-0 sm:gap-2 shrink-0">
                {/* Search / command palette (⌘K). On a wide screen it reads as
                    a search FIELD — the thing people look for when they want to
                    jump somewhere — and says its own shortcut; the bare icon was
                    discoverable only by hovering it. Below `sm` it falls back to
                    the icon, where a 256px pill would not fit. */}
                <button
                  type="button"
                  onClick={() => cmdkRef.current?.()}
                  // Named by exactly what it shows (WCAG 2.5.3 Label in Name),
                  // so "click Search" in voice control finds it; what it opens
                  // is the description.
                  aria-label="Search… ⌘K"
                  aria-keyshortcuts="Meta+K"
                  title="Search pages and commands (⌘K)"
                  className="hidden sm:flex items-center gap-2 w-56 lg:w-64 px-2.5 py-1.5 rounded-lg border border-default bg-surface-muted text-fg-subtle hover:text-fg-muted hover:border-brand/40 transition-colors"
                >
                  <Search className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span className="flex-1 text-left text-sm">Search…</span>
                  <kbd className="shrink-0 rounded border border-default bg-surface px-1.5 py-0.5 text-2xs font-medium text-fg-subtle">⌘K</kbd>
                </button>
                <button
                  type="button"
                  onClick={() => cmdkRef.current?.()}
                  aria-label="Open command palette"
                  title="Search & commands (⌘K)"
                  className="sm:hidden p-3 rounded-lg text-fg-muted hover:text-fg hover:bg-surface-muted transition-colors"
                >
                  <Search className="w-5 h-5" />
                </button>
                {/* Notification bell — global unread-messages indicator. Mirrors
                    the Inbox sidebar badge but stays visible on every page
                    (and when the sidebar is collapsed). */}
                <Link
                  href="/dashboard/inbox?tab=messages"
                  aria-label={unreadCount > 0 ? `Messages — ${unreadCount} unread` : 'Messages'}
                  className="relative p-1.5 max-sm:p-3 rounded-lg text-fg-muted hover:text-fg hover:bg-surface-muted transition-colors"
                >
                  <Bell className="w-5 h-5" />
                  {unreadCount > 0 && (
                    <span className="absolute -top-0.5 -right-0.5 max-sm:top-1 max-sm:right-1 inline-flex items-center justify-center min-w-[16px] h-4 px-1 text-2xs font-bold text-white bg-red-500 rounded-full">
                      {unreadCount > 99 ? '99+' : unreadCount}
                    </span>
                  )}
                </Link>
                {/* Ask — the platform assistant; the
                    full help reference is one click away inside the panel. The one
                    colored (brand-blue) call-to-action in the otherwise-neutral
                    topbar. Gated on the ai_generation entitlement (the ask-agent service
                    enforces it too). Without it the entry stays visible but
                    locked, leading to the plan that includes it — hiding it left
                    people unaware the assistant exists. */}
                {askGate.entitled || askIsHelpOnly ? (
                  <button
                    type="button"
                    onClick={() => setAskOpen(true)}
                    aria-label={askIsHelpOnly ? 'Help' : 'Ask'}
                    title={askIsHelpOnly ? 'Browse help topics' : 'Ask the platform assistant'}
                    className="p-1.5 max-sm:p-3 rounded-full transition-colors"
                    style={{ color: 'var(--pb-brand)', background: 'color-mix(in srgb, var(--pb-brand) 12%, transparent)' }}
                  >
                    <Sparkles className="w-5 h-5" />
                  </button>
                ) : (
                  <FeatureLockedAction flag="ai_generation" label="Ask" icon={Sparkles} iconOnly />
                )}
                {/* Help, the API catalog and the CLI downloads. */}
                <HelpMenu />
                {/* Profile, security, notification preferences, theme, sign out. */}
                <AvatarMenu user={user} isDark={isDark} onToggleDark={toggle} onLogout={logout} />
              </div>
            </div>
          </header>
          <ImpersonationBanner />
          </div>
          <AuthErrorBanner />
          <MfaRequiredBanner />
          {/* The org-policy banner above and this one are mutually exclusive by
              construction (the nudge stands down whenever `user.mfaPolicy` is
              present), so the two can never stack. */}
          <MfaEnrolmentNudge />
          {!enrolmentLimited && <QuotaBanner />}
          {!enrolmentLimited && <QuotaExceededNotice />}
          {/* One-time org setup guide for admins of a new org (self-gating). */}
          {!enrolmentLimited && <SetupGuidePopup user={user} />}

          <main id="main-content" tabIndex={-1} className={`page-reveal ${maxWidthClasses[maxWidth]} mx-auto w-full py-6 px-4 sm:px-6 lg:px-8 ${mainClassName}`}>
            {/* PAGE HEADER. One block, rendered for every route from the props
                pages already pass: breadcrumbs, the h1 (+ any status chip), the
                one-line description, and the page's primary actions on the
                right. Pages keep passing `title`/`subtitle`/`actions` exactly as
                before — the change is where those land. */}
            {/* `sm:flex-wrap` + a title column that never shrinks below ~18rem:
                a wide actions bar (Reports' presets + date pickers) wraps onto
                its own line instead of crushing the title — with `shrink-0`
                actions the h1 truncated to nothing and the subtitle wrapped
                one word per line at tablet widths. */}
            <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-start sm:justify-between">
              <div className="min-w-0 sm:flex-1 sm:basis-72">
                {breadcrumbs && <div className="mb-1.5"><Breadcrumb items={breadcrumbs} /></div>}
                <div className="flex items-center gap-2.5 min-w-0">
                  <h1 className="h1 truncate">{title}</h1>
                  {titleExtra}
                </div>
                {subtitle && (
                  <p className="mt-1 text-sm text-fg-muted">
                    {subtitle}
                  </p>
                )}
              </div>
              {actions && (
                <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2 sm:justify-end">{actions}</div>
              )}
            </div>
            {/* Page-level containment: a crash in the page's content leaves the
                shell, nav and header working. Keyed by the route PATTERN so
                navigating to another page starts clean; `resetKey` also clears
                it between records of one dynamic route. */}
            <ErrorBoundary key={router.pathname} boundary="page" resetKey={router.asPath}>
              {children}
            </ErrorBoundary>
          </main>
        </div>

        {/* Command Palette */}
        <CommandPalette
          isSuperAdmin={isSuperAdmin}
          isAdmin={isAdmin}
          isDark={isDark}
          onToggleDark={toggle}
          onOpenRef={cmdkRef}
        />

        {/* Global step-up fallback. Fires when ANY api method returns
            401 with a STEP_UP_* code — i.e. the user clicked a
            destructive action without a fresh step-up token. The modal
            obtains one and then RESUMES the refused request, so the click
            that started this finishes. A dispatch without a `retry` (the
            SSE stream path, which cannot be replayed into its consumer)
            says so in the dialog rather than closing on a silent no-op.
            STEP_UP_METHOD_REQUIRED means the route accepts only a SECOND
            FACTOR, so the modal hides the password and provider options. */}
        {stepUpFallback && (
          <StepUpModal
            action={stepUpFallback.retry
              ? `Confirm to finish what you started. ${stepUpFallback.message}`
              : `Re-confirm to retry. ${stepUpFallback.message}`}
            details={stepUpFallback.retry ? (
              <p>Confirming here completes the action you just tried — you don&apos;t have to find it again.</p>
            ) : (
              <p>
                This one can&apos;t be resumed automatically: confirming here refreshes your
                verification, then start the action again from where you were.
              </p>
            )}
            requireStrongFactor={stepUpFallback.code === 'STEP_UP_METHOD_REQUIRED'}
            onConfirmed={resumeStepUpAction}
            onClose={() => { if (!resuming) closeStepUpFallback(stepUpFallback); }}
          />
        )}

        {/* Global MFA refusal — explains the 401 and routes to enrolment
            instead of leaving a bare "Unauthorized" toast on a live session. */}
        {mfaPrompt && (
          <MfaRequiredDialog
            code={mfaPrompt.code}
            message={mfaPrompt.message}
            onClose={() => setMfaPrompt(null)}
          />
        )}

        {/* Ask agent panel — read-only, streaming, grounded in docs. Keyed on the
            identity so a user/org change discards the in-memory conversation. */}
        {askOpen && (
          <ErrorBoundary
            boundary="ask-panel"
            compact
            label="Ask"
            onDismiss={() => setAskOpen(false)}
            className="fixed bottom-4 right-4 z-50 w-80 max-w-[calc(100vw-2rem)] shadow-xl"
          >
            <AskPanel key={`${user?.id ?? ''}:${user?.organizationId ?? ''}`} onClose={() => setAskOpen(false)} />
          </ErrorBoundary>
        )}

        {/* `?` (outside a field) and Help → Keyboard shortcuts. */}
        <KeyboardShortcuts />
      </div>
    </ErrorBoundaryRoute>
  );
}
