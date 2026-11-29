import { Megaphone, MessageCircle, Trash2, User } from 'lucide-react';
import { formatRelativeTime } from '@/lib/relative-time';
import { SYSTEM_ORG_ID } from '@/lib/constants';
import { SUPPORT_RESPONSE_TARGETS } from '@pipeline-builder/api-core/feature-flags';
import {
  SUPPORT_CASE_STATUSES, TENANT_SUPPORT_CASE_STATUSES, TENANT_TERMINAL_SUPPORT_CASE_STATUSES,
  type SupportCaseStatus, type TenantSupportCaseStatus,
} from '@pipeline-builder/api-core/wire-vocabulary';
import { EmptyState } from '@/components/ui/EmptyState';
import { Checkbox } from '@/components/ui/Checkbox';
import { TAP_TARGET } from '@/components/ui/responsive';
import type { Message, SupportCaseSummary } from '@/types';

/** Props for the MessageList component. */
/**
 * Case status, in words a customer understands.
 *
 * `awaiting_support` and `awaiting_customer` are the two that matter and the
 * two a raw value gets wrong: the stored name says who is being waited ON,
 * which reads backwards to a tenant looking at their own case. "Waiting on us"
 * / "Waiting on you" is the same fact from the reader's side.
 *
 * EXPORTED so its test can call the real thing. The sibling `isUnreadFor` in
 * this file is not, and its test mirrors a copy instead — whose own comment
 * says it "should fail" if the semantics change, which a copy cannot do.
 */
/**
 * The first-response target a case was opened under, in words.
 *
 * Attached to the case rather than shown only on a pricing page, because the
 * promise belongs on the thing it is about: a customer looking at a case should
 * be able to see what was committed for THAT case, not infer it from what their
 * plan says today.
 *
 * Derived from the case's FROZEN `level`, which is why it stays truthful after a
 * downgrade — the case keeps the target it was opened under.
 *
 * `null` for an unrecognised level rather than a guess: a level this build does
 * not know about must not be described with another level's commitment, and the
 * caller omits the phrase entirely.
 */
export function responseTargetLabel(level: string): string | null {
  // api-core's own phrases — the same ones the add-on descriptions are built from.
  return Object.hasOwn(SUPPORT_RESPONSE_TARGETS, level) ? (SUPPORT_RESPONSE_TARGETS[level] ?? null) : null;
}

/**
 * Every support-case status (api-core `SUPPORT_CASE_STATUSES`), keyed by its
 * wire id: the reader-side label, and — for the statuses a TENANT may set
 * (`TENANT_SUPPORT_CASE_STATUSES`) — the label its option carries.
 * `awaiting_support` and `resolved` are ours to declare (the server refuses them
 * from a tenant); closing is the tenant's own "this is sorted", which only staff
 * may reopen (`TENANT_TERMINAL_SUPPORT_CASE_STATUSES`).
 */
const CASE_STATUS_LABELS = {
  open: 'open',
  awaiting_support: 'waiting on us',
  awaiting_customer: 'waiting on you',
  resolved: 'resolved',
  closed: 'closed',
} as const satisfies Record<SupportCaseStatus, string>;

const TENANT_CASE_STATUS_OPTIONS = {
  open: 'Open — waiting on us',
  awaiting_customer: 'Waiting on me',
  closed: 'Closed',
} as const satisfies Record<TenantSupportCaseStatus, string>;

function isSupportCaseStatus(status: string): status is SupportCaseStatus {
  return (SUPPORT_CASE_STATUSES as readonly string[]).includes(status);
}

/** The status as a reader sees it; an unrecognised one reads as `open`. */
export function caseStatusLabel(status: string): string {
  return isSupportCaseStatus(status) ? CASE_STATUS_LABELS[status] : CASE_STATUS_LABELS.open;
}

/** The statuses a tenant can set, in api-core's order. */
export const TENANT_CASE_STATUSES = TENANT_SUPPORT_CASE_STATUSES.map((value) => ({ value, label: TENANT_CASE_STATUS_OPTIONS[value] }));

/** Statuses a tenant cannot move OUT of (api-core `TENANT_TERMINAL_SUPPORT_CASE_STATUSES`). */
export function isTenantTerminalCaseStatus(status: string): boolean {
  return (TENANT_TERMINAL_SUPPORT_CASE_STATUSES as readonly string[]).includes(status);
}

/**
 * The chip's hover text: case number, status, and the response target it was
 * opened under.
 *
 * Separate from the JSX so it can be tested directly — the target phrase is
 * omitted rather than faked when the level is unrecognised, and that branch is
 * invisible in a rendered string.
 */
export function caseTitle(c: SupportCaseSummary): string {
  const target = responseTargetLabel(c.level);
  const head = `Case #${c.displayNumber} — ${caseStatusLabel(c.status)}`;
  return target ? `${head}. First-response target: ${target}` : head;
}

interface MessageListProps {
  /** Array of messages to display in the inbox. */
  messages: Message[];
  /** Callback when a message row is clicked. */
  onSelect: (message: Message) => void;
  /** ID of the currently selected message, used for highlight styling. */
  selectedId?: string;
  /** The current user's organization ID, used to determine sender display names. */
  currentOrgId: string;
  /** Client-side org id → name backfill, used when the server didn't resolve
   *  `orgName`/`recipientOrgName` onto the row (falls back to the id). */
  resolveOrgName?: (id?: string | null) => string | undefined;
  /** Callback to delete a message by ID. */
  onDelete?: (id: string) => void;
  /**
   * Whether THIS message is deletable by the viewer. Without it the row showed a
   * trash icon on every message while the server allows a non-sysadmin to delete
   * only their OWN root messages — so every inbox row offered an action that
   * came back "Only admins or the message sender can delete messages".
   */
  canDelete?: (msg: Message) => boolean;
  /** True when more inbox pages exist beyond what's rendered. */
  hasMore?: boolean;
  /** True while the next page is loading (disables the button + shows a spinner). */
  loadingMore?: boolean;
  /** Load the next inbox page (server-side pagination). */
  onLoadMore?: () => void;
  /**
   * The org's support cases, keyed by `threadId` — which IS the case identity
   * (the root message's id), so a row looks itself up with no extra request.
   *
   * Absent or empty is normal rather than an error state: support correspondence
   * sent before the support add-on existed has no case record, deliberately
   * (backfilling one would have put months-old "open" cases into the staff queue
   * and poisoned the first-response metric). Those rows simply show no case chip.
   */
  casesByThread?: Record<string, SupportCaseSummary>;
  /**
   * Rows ticked for a bulk action. Rendering a checkbox per row is opt-in:
   * absent (with `onToggleSelect`) = no checkboxes, as before.
   */
  selectedIds?: ReadonlySet<string>;
  /** Tick / untick one row; `range` is a shift-click (extend from the last
   *  toggled row). Never opens the message. */
  onToggleSelect?: (id: string, range: boolean) => void;
  /** Empty-state title override (e.g. "No results" when a search is active). */
  emptyTitle?: string;
  /** Empty-state description override. */
  emptyDescription?: string;
}

/**
 * Returns the display name for a message row: "Announcement", or the OTHER
 * party's org name (server-enriched `*OrgName`, else the client-side
 * `resolveOrgName` backfill, else the raw id). When the current org is the
 * sender, the other party is the recipient, and vice-versa.
 *
 * The support desk (system org) is special-cased: its configured label
 * (`resolveOrgName` → "support and help") wins over the raw "system" org name
 * the server enriches onto the row.
 */
function getDisplayName(
  msg: Message,
  currentOrgId: string,
  resolveOrgName?: (id?: string | null) => string | undefined,
): string {
  if (msg.messageType === 'announcement') return 'Announcement';
  const mine = msg.orgId.toLowerCase() === currentOrgId.toLowerCase();
  const otherId = mine ? msg.recipientOrgId : msg.orgId;
  const otherName = mine ? msg.recipientOrgName : msg.orgName;
  if (otherId?.toLowerCase() === SYSTEM_ORG_ID) {
    return resolveOrgName?.(otherId) || otherName || otherId;
  }
  return otherName || resolveOrgName?.(otherId) || otherId;
}

/**
 * Per-participant unread check. Returns true when the *current* org has not
 * marked this message read — independent of whether other participants have.
 */
function isUnreadFor(msg: Message, currentOrgId: string): boolean {
  // Guard `readBy` — a message pushed via SSE/poll can arrive without it, and
  // this runs for every row on render; an unguarded deref would crash the whole
  // list (matches the `?.` used in useMessages / ThreadView).
  return !msg.readBy?.[currentOrgId.toLowerCase()];
}

/** Extracts the first two characters of a name for avatar display. */
function getAvatarLetters(name: string): string {
  return name.slice(0, 2).toUpperCase();
}

/** Scrollable inbox list displaying message previews with unread indicators. */
/** The case number and status chip for a support thread — nothing for a thread with no case. */
function CaseChip({ supportCase }: { supportCase: SupportCaseSummary | undefined }) {
  if (!supportCase) return null;
  return (
    <span
      className="text-2xs uppercase tracking-wide font-semibold px-1.5 py-0.5 rounded bg-surface-muted text-fg-muted"
      title={caseTitle(supportCase)}
    >
      {`#${supportCase.displayNumber} ${caseStatusLabel(supportCase.status)}`}
    </span>
  );
}

export function MessageList({ messages, onSelect, selectedId, currentOrgId, resolveOrgName, onDelete, canDelete, hasMore, loadingMore, onLoadMore, casesByThread, selectedIds, onToggleSelect, emptyTitle, emptyDescription }: MessageListProps) {
  if (messages.length === 0) {
    return (
      <div className="flex-1 flex items-center justify-center">
        <EmptyState
          icon={MessageCircle}
          illustration="messages"
          title={emptyTitle ?? 'No messages'}
          description={emptyDescription ?? 'Start a conversation or wait for a message'}
        />
      </div>
    );
  }

  return (
    <div className="flex-1 overflow-y-auto">
      {messages.map((msg) => {
        const displayName = getDisplayName(msg, currentOrgId, resolveOrgName);
        const isAnnouncement = msg.messageType === 'announcement';
        const isSelected = selectedId === msg.id;
        const isTicked = selectedIds?.has(msg.id) ?? false;

        return (
          // The row is a plain container, not a control: the OPEN action is a
          // real button (stretched over the row by its ::after, so a click
          // anywhere on the row still opens it), and the checkbox and delete
          // are its siblings, raised above that overlay. A role="button" row
          // wrapping its own buttons was nested-interactive (WCAG 4.1.2).
          <div
            key={msg.id}
            className={`group relative w-full px-3 py-3 flex items-center gap-3 ${onDelete && (!canDelete || canDelete(msg)) ? 'pr-14 sm:pr-10' : ''} transition-colors ${
              isSelected || isTicked
                ? 'bg-info-bg'
                : 'hover:bg-surface-muted'
            }`}
          >
            {/* Bulk-selection checkbox. Above the open button's overlay, so
                ticking a row never opens it. */}
            {onToggleSelect && (
              // Toggled from CLICK, not change: only the mouse event carries
              // `shiftKey` (a range), and Space on a focused checkbox fires a
              // click too, so the keyboard path is the same. `onChange` is the
              // controlled-input no-op React requires.
              <Checkbox
                className="relative z-10 flex-shrink-0 max-sm:w-5 max-sm:h-5"
                checked={isTicked}
                onChange={() => {}}
                onClick={(e) => { onToggleSelect(msg.id, e.shiftKey); }}
                aria-label={`Select message: ${msg.subject || displayName}`}
              />
            )}

            {/* Open the conversation. `data-message-id` marks the row's focus
                target (Back on a phone returns focus here). */}
            <button
              type="button"
              data-message-id={msg.id}
              aria-current={isSelected ? 'true' : undefined}
              onClick={() => onSelect(msg)}
              className="flex-1 min-w-0 flex items-center gap-3 text-left cursor-pointer focus:outline-none after:absolute after:inset-0 after:content-[''] focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-[color:var(--pb-ring)]"
            >
              {/* Avatar */}
              <span
                aria-hidden="true"
                className={`w-10 h-10 rounded-full flex-shrink-0 flex items-center justify-center text-sm font-semibold relative ${
                  isAnnouncement
                    ? 'bg-warning-bg text-warning'
                    : 'bg-info-bg text-info-strong'
                }`}
              >
                {isAnnouncement ? (
                  <Megaphone className="w-5 h-5" />
                ) : (
                  getAvatarLetters(displayName)
                )}
              </span>

              {/* Content */}
              <span className="block flex-1 min-w-0">
                <span className="flex items-center justify-between">
                  <span
                    className={`text-sm truncate ${
                      isUnreadFor(msg, currentOrgId)
                        ? 'font-semibold text-fg'
                        : 'font-medium text-fg-muted'
                    }`}
                  >
                    {displayName}
                  </span>
                  <span className="text-xs text-fg-subtle flex-shrink-0 ml-2">
                    {formatRelativeTime(msg.createdAt)}
                  </span>
                </span>
                <span className="flex items-center justify-between mt-0.5">
                  <span className="block text-xs text-fg-muted truncate">
                    {msg.content.slice(0, 60)}
                  </span>
                  <span className="flex items-center gap-1.5 flex-shrink-0 ml-2">
                    {msg.recipientUserId && (
                      <span
                        className="inline-flex items-center gap-0.5 text-2xs uppercase tracking-wide font-semibold px-1.5 py-0.5 rounded bg-info-bg text-info-strong"
                        title="Direct message — targeted at a specific user"
                      >
                        <User className="w-2.5 h-2.5" />
                        Direct
                      </span>
                    )}
                    {msg.channel && (
                      <span
                        className="text-2xs uppercase tracking-wide font-semibold px-1.5 py-0.5 rounded bg-success-bg text-success"
                        title={`Channel: ${msg.channel}`}
                      >
                        {msg.channel}
                      </span>
                    )}
                    {/* The case number and status, for a support thread that has a
                        case. This is the identifier a customer quotes back, so it
                        belongs on the row rather than only inside the thread.
                        Status is shown as text, not colour alone. */}
                    <CaseChip supportCase={casesByThread?.[msg.id]} />
                    {/* The dot is the visual cue; the sr-only text carries it for
                        screen readers, which can't perceive a colour. */}
                    {isUnreadFor(msg, currentOrgId) && (
                      <span className="inline-flex items-center">
                        <span className="w-2 h-2 rounded-full bg-blue-500" aria-hidden="true" />
                        <span className="sr-only">Unread</span>
                      </span>
                    )}
                  </span>
                </span>
              </span>
            </button>

            {/* Delete button — DIMMED, never hidden, and only where the server
                would allow it.
                It was `opacity-0 group-hover:opacity-100`, which on a touch
                device means it never appears at all: there is no hover on an
                iPad, so the control was unreachable, and with no `focus:`
                escape it was unreachable by keyboard too. Reduced emphasis does
                the same visual job as hiding without taking the action away
                from a whole class of input. */}
            {onDelete && (!canDelete || canDelete(msg)) && (
              <button
                type="button"
                onClick={() => onDelete(msg.id)}
                className={`absolute z-10 right-1.5 top-1/2 -translate-y-1/2 p-1.5 rounded-lg ${TAP_TARGET} text-fg-subtle hover:text-danger hover:bg-danger-bg opacity-60 group-hover:opacity-100 focus:opacity-100 transition-all`}
                title="Delete message"
                aria-label="Delete message"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            )}
          </div>
        );
      })}

      {/* Server-side pagination — appends the next page in place. */}
      {hasMore && onLoadMore && (
        <div className="px-3 py-3">
          <button
            onClick={onLoadMore}
            disabled={loadingMore}
            className="w-full text-center text-xs font-medium py-2 max-sm:py-3.5 rounded-lg text-brand hover:bg-info-bg disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
          >
            {loadingMore ? 'Loading…' : 'Load more'}
          </button>
        </div>
      )}
    </div>
  );
}
