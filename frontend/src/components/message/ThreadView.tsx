// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useState, useEffect, useRef } from 'react';
import { ArrowLeft, Send, Megaphone, MessageCircle, Trash2, Paperclip, X, RefreshCw, Pencil, Check, User, CheckCheck } from 'lucide-react';
import { Textarea } from '@/components/ui/Textarea';
import { IconButton } from '@/components/ui/IconButton';
import { TAP_TARGET } from '@/components/ui/responsive';
import { formatBytes, formatDateTime } from '@/lib/format';
import { MESSAGE_PRIORITY_META, isMessagePriority } from '@/lib/message-priority';
import { MessageAttachments } from '@/components/message/MessageAttachments';
import { SupportCasePanel } from '@/components/message/SupportCasePanel';
import { CannedResponsePicker } from '@/components/message/CannedResponsePicker';
import { useAuth } from '@/hooks/useAuth';
import type { MemberOption } from '@/components/message/RecipientPicker';
import type { MessageEdit } from '@/hooks/useMessages';
import api from '@/lib/api';
import { useFetch } from '@/hooks/useFetch';
import { useMutation } from '@/hooks/useMutation';
import type { Message, MessageAttachment, SupportCaseSummary } from '@/types';
import { scrollBehavior } from '@/lib/motion';
import { SYSTEM_ORG_ID } from '@/lib/constants';
import { LoadingSpinner } from '@/components/ui/Loading';
import { ErrorAlert } from '@/components/ui/ErrorAlert';
import { READ_ONLY_REASON } from '@/components/ui/ReadOnlyNotice';

/**
 * A thread bubble that may be an OPTIMISTIC local reply not yet confirmed by the
 * server. `_status` drives the pending/failed affordances; `_idem` is the stable
 * idempotency key reused on retry so a retried send can't double-post.
 */
type ThreadItem = Message & { _status?: 'sending' | 'failed'; _idem?: string };

/** Why the reply composer is inert — shown on the controls a read-only viewer
 *  can see but not use (the route needs `messages:write`). */
const NO_WRITE_REASON = 'You need the messages:write permission to reply or attach files';

/** Stable idempotency key for one optimistic reply attempt (reused on retry). */
function newReplyKey(): string {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/** Props for the ThreadView component. */
interface ThreadViewProps {
  /** The root message that starts this conversation thread. */
  rootMessage: Message;
  /** The current user's organization ID, used to distinguish sent vs. received messages. */
  currentOrgId: string;
  /** The current user's id — gates the per-message "edit" affordance to the author. */
  currentUserId?: string;
  /** Client-side org id → name backfill for the header (falls back to the id). */
  resolveOrgName?: (id?: string | null) => string | undefined;
  /** Server-side member search — used to resolve a direct-message target user id
   *  to a display name (best-effort). Omitted ⇒ the raw id/"Direct" is shown. */
  fetchMembers?: (orgId: string, search: string) => Promise<MemberOption[]>;
  /**
   * The support case for this thread, when it has one.
   *
   * Absent is normal, not an error: support correspondence raised before cases
   * existed has no case record (backfilling would have put months-old "open"
   * cases into the staff queue), so those threads simply show no panel.
   */
  supportCase?: SupportCaseSummary;
  /** Live designated contacts of this org — the handover candidates. */
  supportContacts?: { userId: string }[];
  /** Called after a case change, so the caller can refresh its copy. */
  onCaseChanged?: () => void;
  /** Callback to navigate back to the message list (mobile). */
  onBack: () => void;
  /**
   * Move focus to Back on open. The one-column (phone) inbox swaps the list
   * out for the thread, so the row the user just activated is gone and focus
   * would otherwise fall to the page.
   */
  autoFocusBack?: boolean;
  /** Callback to mark the entire thread as read when opened. */
  onThreadRead: (id: string) => void;
  /** Callback to delete the conversation (root message + replies). */
  onDelete?: (id: string) => void;
  /**
   * Called when a reply to an ANNOUNCEMENT came back as a new thread: the server
   * never threads a customer's answer under a broadcast, it opens a support
   * conversation of their own, so the caller should switch to it.
   */
  onFollowUpCreated?: (root: Message) => void;
  /**
   * Whether the viewer may delete THIS thread's root. Same server rule as the
   * list's trash icon: `messages:write` plus author-and-root for anyone who is
   * not a sysadmin.
   */
  canDelete?: (msg: Message) => boolean;
  /**
   * Whether the viewer holds `messages:write` — what PATCH /messages/:id,
   * POST /messages/:id/reply and POST /messages/attachments all require. Without
   * it the edit affordance is not rendered and the reply composer (text, attach
   * and send) stays visible but inert with the reason on it: the viewer is
   * already reading the thread, so silently dropping the composer would read as
   * a broken page rather than as a permission they don't have.
   */
  canWrite?: boolean;
  /**
   * A read-only (impersonation) session. The server refuses every write it
   * sends, so this overrides the case author's carve-out below as well — the
   * operator viewing as the case author must not get a live composer.
   */
  readOnly?: boolean;
  /**
   * The latest MESSAGE_EDITED frame from the live stream (useMessages'
   * `lastEdit`). When it names this thread, the thread re-reads so an edit
   * made elsewhere shows without reopening it.
   */
  lastEdit?: MessageEdit | null;
}

/** Colored badge indicating message priority; renders nothing for "normal" (or an unknown) priority. */
function PriorityBadge({ priority }: { priority: string }) {
  const badge = isMessagePriority(priority) ? MESSAGE_PRIORITY_META[priority].badge : null;
  if (!badge) return null;
  const Icon = badge.icon;
  return (
    <span className={`inline-flex items-center gap-1 px-2 py-0.5 text-xs font-medium rounded-full ${badge.className}`}>
      <Icon className="w-3 h-3" />
      {priority}
    </span>
  );
}

/** Chat-style thread view displaying a conversation with reply input. */
export function ThreadView({ rootMessage, currentOrgId, currentUserId, resolveOrgName, fetchMembers, onBack, autoFocusBack = false, onThreadRead, onDelete, onFollowUpCreated, canDelete, canWrite = false, readOnly = false, supportCase, supportContacts = [], onCaseChanged, lastEdit = null }: ThreadViewProps) {
  const { organizations } = useAuth();
  const backRef = useRef<HTMLButtonElement>(null);
  // Once per thread: read on mount only (the inbox keys this view by thread, so
  // a new thread remounts), never again when the viewport later changes.
  const [focusBackOnOpen] = useState(autoFocusBack);
  useEffect(() => { if (focusBackOnOpen) backRef.current?.focus(); }, [focusBackOnOpen]);
  // The current org's own display name, for labelling optimistic (own) bubbles
  // before the server round-trip returns the resolved name.
  const currentOrgName = organizations.find((o) => o.id.toLowerCase() === currentOrgId.toLowerCase())?.name;

  /**
   * ONE org-label resolver for every org this view names — the thread header and
   * each individual bubble.
   *
   * The name is normally resolved SERVER-side (`enrichWithOrgNames` labels every
   * row the message service returns), with the page's `resolveOrgName` map as a
   * client backfill — it is also what maps the system support org to the support
   * alias instead of its literal name, "system". Both are best-effort, so a
   * lookup that genuinely fails must not show the raw org UUID as visible text —
   * meaningless to the reader, and mid-conversation it reads as a rendering bug.
   * The last resort is honest generic copy, with the id kept in `title` so
   * support can still identify the org.
   */
  const orgLabel = (orgId: string | null | undefined, serverName?: string | null): string => {
    if (!orgId) return 'another organization';
    const isMine = orgId.toLowerCase() === currentOrgId.toLowerCase();
    return serverName
      || resolveOrgName?.(orgId)
      || (isMine ? currentOrgName : undefined)
      || (isMine ? 'your organization' : 'another organization');
  };

  /**
   * A SUPPORT thread replies through its own route, and a wider set of people
   * may use it.
   *
   * `POST /messages/support/:id/reply` runs on `messages:read` and admits the
   * case AUTHOR, the case's tenant CONTACT, or staff — deliberately, so the
   * member who raised a case can answer it even with no `messages:write`. That
   * carve-out was built for exactly this person, and the UI was sending every
   * reply through `POST /messages/:id/reply` (`messages:write`) with the box
   * disabled on `!canWrite`, so a read-only member who filed a case could not
   * reply to their own case. The tell was `replyToSupportCase` sitting in the
   * api client with no caller at all.
   *
   * The condition mirrors the server's rather than trusting it to refuse:
   * showing an enabled box that 403s is worse than showing a disabled one.
   */
  const isSupportThread = Boolean(supportCase);
  const mayReplyToCase = isSupportThread && Boolean(currentUserId) && (
    rootMessage.createdBy === currentUserId
    || supportCase!.tenantContact === currentUserId
    || currentOrgId === SYSTEM_ORG_ID
  );
  const isRootMine = rootMessage.orgId.toLowerCase() === currentOrgId.toLowerCase();
  // An announcement is one-way for its SENDER: the server refuses a reply on the
  // broadcast itself (staff answer each customer in that customer's own thread).
  const ownAnnouncement = rootMessage.messageType === 'announcement' && isRootMine;
  const canReply = !readOnly && !ownAnnouncement && (canWrite || mayReplyToCase);
  const noReplyReason = readOnly ? READ_ONLY_REASON
    : ownAnnouncement ? 'Announcements are one-way. Customers who reply get their own conversation, where you can answer them.'
      : NO_WRITE_REASON;

  // The counterparty org for the header: the recipient when the thread is one we
  // started, else the sender.
  const counterpartyOrgId = isRootMine ? rootMessage.recipientOrgId : rootMessage.orgId;
  const counterpartyName = isRootMine
    ? orgLabel(rootMessage.recipientOrgId, rootMessage.recipientOrgName)
    : orgLabel(rootMessage.orgId, rootMessage.orgName);

  // #4 — resolve a direct-message TARGET user id to a display name (best-effort).
  // The target lives in rootMessage.recipientOrgId; a single members lookup maps
  // its id → username. Fails soft (leaves the id/"Direct" as-is).
  const targetLookup = useFetch(
    async () => {
      const rows = await fetchMembers!(rootMessage.recipientOrgId, '');
      return rows.find((m) => m.id === rootMessage.recipientUserId)?.username ?? '';
    },
    [rootMessage.recipientUserId, rootMessage.recipientOrgId, fetchMembers],
    {
      enabled: !!rootMessage.recipientUserId && !!fetchMembers && rootMessage.recipientOrgId !== '*',
      // Best-effort: a failed lookup leaves the id / "Direct" label as it was.
      clearDataOnError: true,
    },
  );
  const targetUserName = targetLookup.data ?? '';
  const [thread, setThread] = useState<ThreadItem[]>([]);
  const [replyContent, setReplyContent] = useState('');
  // Inline content-edit state (author-only). `editingId` is the message being
  // edited; `editText` its working copy; `editError` a failed-save message.
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editText, setEditText] = useState('');
  const [editError, setEditError] = useState('');
  const [replyAttachments, setReplyAttachments] = useState<MessageAttachment[]>([]);
  const [uploadError, setUploadError] = useState('');
  const fileInputRef = useRef<HTMLInputElement>(null);
  // Monotonic counter for optimistic temp ids — stable within this mount and
  // never collides with a server UUID.
  const optimisticSeq = useRef(0);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const onThreadReadRef = useRef(onThreadRead);
  onThreadReadRef.current = onThreadRead;

  // `useFetch` owns the stale-response guard: fast thread switching can resolve
  // an older read after a newer one, and it drops the superseded write.
  const threadQ = useFetch(
    async (signal) => (await api.getThread(rootMessage.id, { signal })).data?.messages || [],
    [rootMessage.id],
    {
      // The local copy is what the optimistic reply bubbles are appended to.
      onSuccess: (messages) => setThread(messages),
      // A failed read still shows the message that opened the thread.
      onError: () => setThread([rootMessage]),
    },
  );
  const loading = threadQ.loading;

  // A live edit in THIS thread: re-read it, and swap each edited row in place
  // by id — so an optimistic reply still sending (or failed) keeps its bubble,
  // and the list does not flash back to the loading state.
  const editSeq = lastEdit?.seq ?? 0;
  const editHere = !!lastEdit && (lastEdit.threadId === rootMessage.id || lastEdit.threadId === rootMessage.threadId);
  useEffect(() => {
    if (!editSeq || !editHere) return;
    const controller = new AbortController();
    api.getThread(rootMessage.id, { signal: controller.signal })
      .then((res) => {
        const fresh = new Map((res.data?.messages ?? []).map((m) => [m.id, m]));
        setThread((prev) => prev.map((m) => fresh.get(m.id) ?? m));
      })
      .catch(() => { /* best-effort: the thread keeps what it shows */ });
    return () => controller.abort();
    // Each new frame (a new seq) re-reads once.
  }, [editSeq, editHere, rootMessage.id]);
  useEffect(() => {
    // Mark thread as read when viewing.
    onThreadReadRef.current(rootMessage.id);
  }, [rootMessage.id]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: scrollBehavior() });
  }, [thread]);

  /** Flip an optimistic bubble to the failed state so its retry/dismiss shows. */
  const markFailed = (tempId: string) =>
    setThread((prev) => prev.map((m) => (m.id === tempId ? { ...m, _status: 'failed' } : m)));

  /** Fire the reply request and reconcile the optimistic bubble in place. */
  const submitReply = async (tempId: string, content: string, attachments: MessageAttachment[], idem: string) => {
    const ids = attachments.map((a) => a.id);
    try {
      // The support route when this is a case, so the carve-out's permission
      // floor is the one that applies.
      const result = isSupportThread
        ? await api.replyToSupportCase(rootMessage.id, content, ids.length ? ids : undefined, idem)
        : await api.replyToMessage(rootMessage.id, content, ids.length ? ids : undefined, idem);
      const row = result?.data;
      if (row && rootMessage.messageType === 'announcement' && row.threadId !== rootMessage.id) {
        // An answer to a broadcast opens its own support conversation (the server
        // never threads it under the announcement): drop the bubble, go there.
        setThread((prev) => prev.filter((m) => m.id !== tempId));
        onFollowUpCreated?.(row);
      } else if (row) {
        // Swap the temp bubble for the authoritative server row (real id/author/time).
        setThread((prev) => prev.map((m) => (m.id === tempId ? row : m)));
      } else {
        markFailed(tempId);
      }
    } catch {
      markFailed(tempId);
    }
  };

  const handleSendReply = async () => {
    // Block send while an attachment is still uploading — we snapshot
    // replyAttachments here, so an in-flight upload would otherwise be dropped.
    // `canWrite` is re-checked here too: the composer is inert without it, but
    // Enter-to-send would otherwise bypass the disabled button.
    if (!canReply || !replyContent.trim() || uploading) return;

    const content = replyContent.trim();
    const attachments = replyAttachments;
    const tempId = `optimistic-${optimisticSeq.current++}`;
    const idem = newReplyKey();

    // Optimistic bubble: borrow the root's shape, override the reply-specific
    // fields, and render immediately so the input can clear without waiting on
    // the round-trip. Reconciled by submitReply on success/failure.
    const optimistic: ThreadItem = {
      ...rootMessage,
      id: tempId,
      threadId: rootMessage.id,
      orgId: currentOrgId,
      // Override the inherited root-sender name with our OWN org's name — the
      // reply is from the current org, not necessarily the root's sender.
      orgName: currentOrgName,
      createdBy: 'You',
      content,
      attachments,
      createdAt: new Date().toISOString(),
      _status: 'sending',
      _idem: idem,
    };
    setThread((prev) => [...prev, optimistic]);
    setReplyContent('');
    setReplyAttachments([]);

    await submitReply(tempId, content, attachments, idem);
  };

  /** Retry a failed optimistic bubble, reusing its idempotency key. */
  const handleRetry = async (item: ThreadItem) => {
    setThread((prev) => prev.map((m) => (m.id === item.id ? { ...m, _status: 'sending' } : m)));
    await submitReply(item.id, item.content, item.attachments ?? [], item._idem ?? newReplyKey());
  };

  /** Drop a failed optimistic bubble (and restore its text for editing). */
  const handleDismissFailed = (item: ThreadItem) => {
    setThread((prev) => prev.filter((m) => m.id !== item.id));
    setReplyContent((cur) => cur || item.content);
  };

  /** Enter inline-edit mode for one of the author's own messages. */
  const beginEdit = (item: ThreadItem) => {
    setEditingId(item.id);
    setEditText(item.content);
    setEditError('');
  };

  const cancelEdit = () => {
    setEditingId(null);
    setEditText('');
    setEditError('');
  };

  /** Persist a content edit, then patch the bubble in place (content + editedAt). */
  const editMutation = useMutation({
    fn: async (id: string, content: string) => {
      const res = await api.editMessage(id, content);
      const updated = res.data?.message;
      if (!updated) throw new Error('Edit failed');
      return updated;
    },
    scopeKey: rootMessage.id,
    errorFallback: 'Failed to save edit',
    onSuccess: (updated, id) => {
      setThread((prev) => prev.map((m) => (m.id === id ? { ...m, content: updated.content, editedAt: updated.editedAt } : m)));
      cancelEdit();
    },
    onError: (_err, message) => setEditError(message),
  });
  const savingEdit = editMutation.pending;
  const saveEdit = async (id: string) => {
    const content = editText.trim();
    if (!content) return;
    setEditError('');
    await editMutation.run(id, content);
  };

  const upload = useMutation({
    fn: async (files: File[]) => {
      for (const file of files) {
        const res = isSupportThread ? await api.uploadSupportAttachment(file) : await api.uploadAttachment(file);
        if (res.data?.attachment) setReplyAttachments((cur) => [...cur, res.data.attachment]);
      }
    },
    scopeKey: rootMessage.id,
    errorFallback: 'Attachment upload failed',
    onError: (_err, message) => setUploadError(message),
  });
  const uploading = upload.pending;

  const handleFilesSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = ''; // allow re-selecting the same file
    // Gated on `canReply`, the same rule as the attach button and Send: a
    // requester on their own support case holds only `messages:read`, so the
    // upload goes through the support carve-out (`messages:read`) on a case
    // thread — the general route needs `messages:write` and would 403.
    if (!canReply || files.length === 0) return;
    setUploadError('');
    await upload.run(files);
  };

  const removeReplyAttachment = (id: string) => setReplyAttachments((cur) => cur.filter((a) => a.id !== id));

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void handleSendReply();
    }
  };

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="flex items-center gap-2 sm:gap-3 px-3 sm:px-4 py-3 border-b border-default bg-surface">
        <IconButton
          ref={backRef}
          onClick={onBack}
          aria-label="Back"
          className={`lg:hidden -ml-1.5 ${TAP_TARGET}`}
        >
          <ArrowLeft className="w-5 h-5 text-fg-muted" />
        </IconButton>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            {rootMessage.messageType === 'announcement' ? (
              <Megaphone className="w-4 h-4 text-warning flex-shrink-0" />
            ) : (
              <MessageCircle className="w-4 h-4 text-brand flex-shrink-0" />
            )}
            {/* `title` keeps the org id reachable for support even when the name
                resolved (or fell back to generic copy) — it is never the label. */}
            <h2 className="text-base font-semibold text-fg truncate" title={rootMessage.messageType === 'announcement' ? undefined : counterpartyOrgId}>
              {rootMessage.messageType === 'announcement' ? 'Announcement' : counterpartyName}
            </h2>
            {rootMessage.recipientUserId && (
              <span
                className="inline-flex items-center gap-0.5 text-2xs uppercase tracking-wide font-semibold px-1.5 py-0.5 rounded bg-info-bg text-info-strong flex-shrink-0"
                title="Direct message — targeted at a specific user"
              >
                <User className="w-2.5 h-2.5" />
                {targetUserName ? `Direct · ${targetUserName}` : 'Direct'}
              </span>
            )}
            <PriorityBadge priority={rootMessage.priority} />
          </div>
          <p className="text-xs text-fg-muted truncate">
            {rootMessage.subject}
          </p>
        </div>
        {onDelete && (!canDelete || canDelete(rootMessage)) && (
          <IconButton
            // Only ASKS: the caller confirms, and closes the thread once the
            // delete lands. Leaving here first meant a cancelled confirm had
            // already thrown the reader out of the conversation.
            onClick={() => onDelete(rootMessage.id)}
            tone="danger"
            className={`flex-shrink-0 ${TAP_TARGET}`}
            title="Delete conversation"
            aria-label="Delete conversation"
          >
            <Trash2 className="w-4 h-4" />
          </IconButton>
        )}
      </div>

      {/* The case controls, directly under the header so the case number, its
          status and its response target are visible without scrolling the
          conversation. Rendered only when the thread HAS a case — correspondence from
          an org without a support entitlement has none, deliberately. */}
      {supportCase && (
        <div className="px-3 sm:px-4 pt-3">
          <SupportCasePanel
            supportCase={supportCase}
            contacts={supportContacts}
            onChanged={onCaseChanged}
            readOnly={readOnly}
          />
        </div>
      )}

      {/* Messages */}
      <div className="flex-1 overflow-y-auto px-3 sm:px-4 py-4 space-y-4">
        {loading ? (
          <div className="flex items-center justify-center py-8">
            <LoadingSpinner label="Loading conversation" />
          </div>
        ) : (
          thread.map((msg) => {
            const isMine = msg.orgId.toLowerCase() === currentOrgId.toLowerCase();
            const isSending = msg._status === 'sending';
            const isFailed = msg._status === 'failed';
            const isEditing = editingId === msg.id;
            // Author-only edit affordance: a settled (non-optimistic) message the
            // current user authored, AND `messages:write` (what PATCH /messages/:id
            // asks for before it ever looks at authorship). Server re-checks both.
            const canEdit = canWrite && isMine && !isSending && !isFailed && !!currentUserId && msg.createdBy === currentUserId;
            // #9 read receipt — a settled message I sent that the RECIPIENT org has
            // stamped read (readBy is keyed by org id). Broadcasts ('*') have no
            // single recipient, so they never show a receipt.
            const seenByRecipient = isMine && !isSending && !isFailed
              && !!msg.recipientOrgId && msg.recipientOrgId !== '*'
              && !!msg.readBy?.[msg.recipientOrgId.toLowerCase()];
            return (
              <div
                key={msg.id}
                className={`group flex flex-col ${isMine ? 'items-end' : 'items-start'}`}
              >
                <div
                  className={`max-w-[85%] sm:max-w-[75%] min-w-0 break-words rounded-xl px-3 sm:px-4 py-2.5 ${
                    isMine
                      ? 'bg-brand-solid text-white'
                      : 'bg-surface-muted text-fg'
                  } ${isSending ? 'opacity-70' : ''} ${isFailed ? 'ring-2 ring-danger-border' : ''}`}
                >
                  <div className={`flex items-center gap-2 text-xs mb-1 ${isMine ? 'text-blue-100' : 'text-fg-muted'}`}>
                    {/* Same resolution chain as the header, so an empty name lookup
                        never prints a raw UUID inside the bubble. */}
                    <span title={msg.orgId}>{msg.createdBy} ({orgLabel(msg.orgId, msg.orgName)})</span>
                    {canEdit && !isEditing && (
                      <button
                        onClick={() => beginEdit(msg)}
                        className="ml-auto opacity-60 group-hover:opacity-100 focus:opacity-100 transition-opacity hover:underline inline-flex items-center gap-0.5"
                        aria-label="Edit message"
                        title="Edit"
                      >
                        <Pencil className="w-3 h-3" /> Edit
                      </button>
                    )}
                  </div>
                  {isEditing ? (
                    <div className="space-y-1.5">
                      <Textarea
                        value={editText}
                        onChange={(e) => setEditText(e.target.value)}
                        rows={3}
                        className="w-full resize-none text-fg"
                        aria-label="Edit message content"
                      />
                      {editError && <p className="text-xs text-red-200">{editError}</p>}
                      <div className="flex items-center gap-2 justify-end">
                        <button onClick={cancelEdit} disabled={savingEdit} className="text-xs font-medium hover:underline disabled:opacity-50">Cancel</button>
                        <button
                          onClick={() => saveEdit(msg.id)}
                          disabled={savingEdit || !editText.trim()}
                          className="inline-flex items-center gap-1 text-xs font-medium hover:underline disabled:opacity-50"
                        >
                          <Check className="w-3 h-3" /> {savingEdit ? 'Saving…' : 'Save'}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <p className="text-sm whitespace-pre-wrap">{msg.content}</p>
                  )}
                  {/* Optimistic bubbles hold no server id yet, so skip the
                      attachment fetch until the real row lands. */}
                  {!isSending && !isFailed && !isEditing && <MessageAttachments messageId={msg.id} attachments={msg.attachments} />}
                  <div className={`text-xs mt-1 flex items-center gap-1 ${isMine ? 'text-blue-200' : 'text-fg-subtle'}`}>
                    <span>{isSending ? 'Sending…' : formatDateTime(msg.createdAt)}</span>
                    {msg.editedAt && !isSending && <span className="italic">(edited)</span>}
                    {seenByRecipient && (
                      <span className="ml-auto inline-flex items-center gap-0.5" title="Seen by the recipient">
                        <CheckCheck className="w-3 h-3" /> Seen
                      </span>
                    )}
                  </div>
                </div>
                {isFailed && (
                  <div className="flex items-center gap-2 mt-1 text-xs text-danger">
                    <span>Failed to send</span>
                    <button onClick={() => handleRetry(msg)} className="inline-flex items-center gap-1 font-medium hover:underline">
                      <RefreshCw className="w-3 h-3" /> Retry
                    </button>
                    <button onClick={() => handleDismissFailed(msg)} className="font-medium hover:underline" aria-label="Dismiss failed reply">
                      Dismiss
                    </button>
                  </div>
                )}
              </div>
            );
          })
        )}
        <div ref={messagesEndRef} />
      </div>

      {/* Reply input */}
      <div className="px-3 sm:px-4 py-3 border-t border-default bg-surface">
        {/* Pending reply attachments */}
        {replyAttachments.length > 0 && (
          <ul className="mb-2 space-y-1">
            {replyAttachments.map((a) => (
              <li key={a.id} className="flex items-center gap-2 text-xs bg-surface-muted rounded px-2 py-1">
                <Paperclip className="w-3 h-3 text-fg-subtle shrink-0" />
                <span className="truncate flex-1 text-fg-muted">{a.filename}</span>
                <span className="text-fg-subtle shrink-0">{formatBytes(a.sizeBytes)}</span>
                <button type="button" onClick={() => removeReplyAttachment(a.id)} className={`text-fg-subtle hover:text-danger shrink-0 ${TAP_TARGET}`} aria-label={`Remove ${a.filename}`}>
                  <X className="w-3.5 h-3.5" />
                </button>
              </li>
            ))}
          </ul>
        )}
        <ErrorAlert message={uploadError} className="mb-2" />
        {/* Only when the viewer actually cannot reply: a requester on their own
            support case may reply and attach on messages:read alone. */}
        {!canReply && !canWrite && !readOnly && (
          <p className="mb-2 text-xs text-fg-muted">
            You can read this conversation, but replying and attaching files need the
            &ldquo;messages:write&rdquo; permission.
          </p>
        )}
        <div className="flex items-end gap-2">
          <input
            ref={fileInputRef}
            type="file"
            multiple
            className="hidden"
            onChange={handleFilesSelected}
            aria-label="Attach files to reply"
          />
          <button
            onClick={() => fileInputRef.current?.click()}
            disabled={uploading || !canReply}
            aria-label="Attach files"
            title={canReply ? (uploading ? 'Uploading…' : 'Attach files') : noReplyReason}
            className={`p-2.5 rounded-xl text-fg-muted hover:text-brand hover:bg-surface-muted disabled:opacity-50 transition-colors shrink-0 ${TAP_TARGET}`}
          >
            <Paperclip className="w-5 h-5" />
          </button>
          {/* The canned-reply picker, for STAFF on a support case only.
              `currentOrgId === SYSTEM_ORG_ID` is the staff signal available
              here. The component degrades safely for a tenant anyway — the
              route is sysadmin-gated, so the list comes back empty and it
              renders nothing — but offering a control that can only ever be
              empty is worse than not offering it.

              It INSERTS, never sends: the value of a canned reply is the part
              the staff member then changes. */}
          {supportCase && currentOrgId === SYSTEM_ORG_ID && canWrite && (
            <CannedResponsePicker
              onPick={(body) => setReplyContent((cur) => (cur.trim() ? `${cur.trimEnd()}\n\n${body}` : body))}
            />
          )}
          <Textarea
            value={replyContent}
            onChange={(e) => setReplyContent(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={!canReply ? noReplyReason : rootMessage.messageType === 'announcement' ? 'Reply to start a conversation with support... (Enter to send)' : 'Type your reply... (Enter to send, Shift+Enter for new line)'}
            aria-label="Reply to conversation"
            title={canReply ? undefined : noReplyReason}
            disabled={!canReply}
            rows={2}
            // 16px on a phone: iOS zooms the page into any field set smaller.
            className="flex-1 min-w-0 resize-none max-sm:text-base"
          />
          <button
            onClick={handleSendReply}
            disabled={!canReply || !replyContent.trim() || uploading}
            aria-label="Send reply"
            title={canReply ? undefined : noReplyReason}
            className={`p-2.5 rounded-xl bg-brand-solid text-white hover:bg-brand-solid-strong disabled:opacity-50 disabled:cursor-not-allowed transition-colors shrink-0 ${TAP_TARGET}`}
          >
            <Send className="w-5 h-5" />
          </button>
        </div>
      </div>
    </div>
  );
}
