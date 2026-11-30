'use client';

import { useState, useCallback, useId } from 'react';
import { Save } from 'lucide-react';
import api from '@/lib/api';
import { useFetch } from '@/hooks/useFetch';
import { useMutation } from '@/hooks/useMutation';
import { queries } from '@/lib/api-cache';
import { runQuery } from '@/lib/query-cache';
import { useToast } from '@/components/ui/Toast';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { Checkbox } from '@/components/ui/Checkbox';
import type { OrganizationMember } from '@/types';
import type {
  ComplianceNotificationPreference,
  ComplianceNotificationPreferenceWrite,
} from '@/types/compliance-notifications';
import { DIGEST_MODE_LABELS, formatError } from '@/lib/constants';
import { PLUGIN_SECURITY_DIGEST_MODES, type PluginSecurityDigestMode } from '@pipeline-builder/api-core/wire-vocabulary';
import { LoadingSpinner } from '@/components/ui/Loading';
import { Card } from '@/components/ui/Card';

interface NotificationPreferencesManagerProps {
  readOnly?: boolean;
}

const labelClass = 'block text-xs font-medium text-fg-muted mb-1';

const NO_MEMBERS: OrganizationMember[] = [];

export default function NotificationPreferencesManager({ readOnly = false }: NotificationPreferencesManagerProps) {
  const uid = useId();
  const toast = useToast();
  const [hasSecret, setHasSecret] = useState(false);

  const [notifyOnBlock, setNotifyOnBlock] = useState(true);
  const [notifyOnWarning, setNotifyOnWarning] = useState(false);
  const [emailEnabled, setEmailEnabled] = useState(false);
  const [digestMode, setDigestMode] = useState<PluginSecurityDigestMode>('immediate');
  const [webhookUrl, setWebhookUrl] = useState('');
  const [webhookSecret, setWebhookSecret] = useState('');

  // Email recipient picker: org members + the selected subset (empty = all admins).
  const [selectedUserIds, setSelectedUserIds] = useState<Set<string>>(new Set());

  const apply = useCallback((p: ComplianceNotificationPreference) => {
    setNotifyOnBlock(p.notifyOnBlock);
    setNotifyOnWarning(p.notifyOnWarning);
    setEmailEnabled(p.emailEnabled);
    setDigestMode(p.digestMode);
    setSelectedUserIds(new Set(p.targetUsers ?? []));
    setWebhookUrl(p.webhookUrl ?? '');
    setHasSecret(p.hasWebhookSecret);
    setWebhookSecret('');
  }, []);

  const { data: loaded, loading } = useFetch(async () => {
    const orgId = api.getOrganizationId();
    const [prefRes, memberRes] = await Promise.all([
      api.getComplianceNotificationPreference(),
      // Recipient picker needs the whole active roster — drained page by page,
      // since any single page leaves the members past it unpickable.
      orgId ? runQuery(queries.allOrgMembers(orgId, { status: 'active' })) : Promise.resolve(null),
    ]);
    return {
      preference: prefRes.data?.preference ?? null,
      members: memberRes?.filter((m) => m.isActive) ?? [],
    };
  }, [], {
    // Seed the form from the saved preference.
    onSuccess: (value) => { if (value.preference) apply(value.preference); },
    onError: (err) => toast.error(formatError(err, 'Failed to load notification preferences')),
  });
  const members: OrganizationMember[] = loaded?.members ?? NO_MEMBERS;

  const toggleUser = (id: string) => {
    if (readOnly) return;
    setSelectedUserIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  const save = useMutation({
    fn: async () => {
      // Prune selections against the roster ONLY when it actually loaded — a
      // failed/empty members fetch must not wipe the saved recipients. The
      // backend re-intersects targetUsers with org membership at send time, so
      // sending an unpruned list is safe. Empty = all org admins (null).
      const selected = [...selectedUserIds];
      const memberIds = new Set(members.map((m) => m.id));
      const targetUsers = members.length > 0 ? selected.filter((id) => memberIds.has(id)) : selected;
      const body: ComplianceNotificationPreferenceWrite = {
        notifyOnBlock,
        notifyOnWarning,
        emailEnabled,
        digestMode,
        targetUsers: targetUsers.length > 0 ? targetUsers : null,
        webhookUrl: webhookUrl.trim() || null,
      };
      if (webhookSecret.trim()) body.webhookSecret = webhookSecret.trim();
      return api.updateComplianceNotificationPreference(body);
    },
    errorFallback: 'Failed to save notification preferences',
    toast: { success: 'Notification preferences saved', error: true },
    onSuccess: (res) => { if (res.data?.preference) apply(res.data.preference); },
  });
  const saving = save.pending;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (readOnly) return;
    await save.run();
  };

  if (loading) {
    return <div className="flex justify-center py-12"><LoadingSpinner label="Loading notification preferences" /></div>;
  }

  return (
    <Card as="form" onSubmit={handleSubmit} className="space-y-5 max-w-2xl">
      <div>
        <h3 className="text-sm font-semibold text-fg">Compliance notifications</h3>
        <p className="text-xs text-fg-muted mt-1">
          How this org is notified when a compliance check blocks an operation or raises warnings.
          Notifications always appear in the in-app inbox; email and webhook are opt-in below.
        </p>
      </div>

      {/* Severity gating */}
      <fieldset className="space-y-2" disabled={readOnly}>
        <legend className="sr-only">Severity</legend>
        <label className="flex items-center gap-2 text-sm">
          <Checkbox checked={notifyOnBlock} onChange={(e) => setNotifyOnBlock(e.target.checked)} disabled={readOnly} />
          Notify on <strong>blocks</strong> (violations that stop an operation)
        </label>
        <label className="flex items-center gap-2 text-sm">
          <Checkbox checked={notifyOnWarning} onChange={(e) => setNotifyOnWarning(e.target.checked)} disabled={readOnly} />
          Notify on <strong>warnings</strong> (non-blocking issues)
        </label>
      </fieldset>

      {/* Email */}
      <div className="space-y-2 border-t border-default pt-4">
        <label className="flex items-center gap-2 text-sm">
          <Checkbox checked={emailEnabled} onChange={(e) => setEmailEnabled(e.target.checked)} disabled={readOnly} />
          <strong>Email</strong> notifications
        </label>
        <div>
          <div className="flex items-center justify-between mb-1">
            <span className={labelClass + ' mb-0'} id={`${uid}-recipients`}>Recipients</span>
            <span className="text-xs text-fg-subtle">{selectedUserIds.size === 0 ? 'All org admins' : `${selectedUserIds.size} selected`}</span>
          </div>
          {members.length === 0 ? (
            <p className="text-xs text-fg-muted">No members to choose from.</p>
          ) : (
            <div className={`max-h-48 overflow-y-auto border border-default rounded divide-y divide-default ${(!emailEnabled || readOnly) ? 'opacity-60 pointer-events-none' : ''}`}>
              {members.map((m) => (
                <label key={m.id} className="flex items-center gap-2 px-3 py-1.5 text-sm cursor-pointer hover:bg-surface-muted">
                  <Checkbox
                    checked={selectedUserIds.has(m.id)}
                    onChange={() => toggleUser(m.id)}
                    disabled={readOnly || !emailEnabled}
                  />
                  <span className="font-medium text-fg">{m.username}</span>
                  <span className="text-fg-muted">{m.email}</span>
                  {(m.role === 'admin' || m.role === 'owner') && <Badge color="blue">{m.role}</Badge>}
                </label>
              ))}
            </div>
          )}
          <p className="text-xs text-fg-muted mt-1">
            Select specific recipients, or leave all unchecked to email every org admin.
          </p>
        </div>
      </div>

      {/* Webhook */}
      <div className="space-y-2 border-t border-default pt-4">
        <div>
          <label className={labelClass} htmlFor={`${uid}-webhook-url`}>Webhook URL</label>
          <Input
            id={`${uid}-webhook-url`}
            type="url"
            value={webhookUrl}
            onChange={(e) => setWebhookUrl(e.target.value)}
            disabled={readOnly}
            placeholder="https://… (leave blank to disable)"
            className="disabled:opacity-60"
          />
        </div>
        <div>
          <label className={labelClass} htmlFor={`${uid}-webhook-secret`}>Webhook signing secret</label>
          <Input
            id={`${uid}-webhook-secret`}
            type="password"
            autoComplete="off"
            value={webhookSecret}
            onChange={(e) => setWebhookSecret(e.target.value)}
            disabled={readOnly}
            placeholder={hasSecret ? '(leave blank to keep existing)' : 'optional — signs the X-PB-Signature header'}
            className="font-mono disabled:opacity-60"
          />
        </div>
      </div>

      {/* Digest cadence */}
      <div className="border-t border-default pt-4">
        <label className={labelClass} htmlFor={`${uid}-cadence`}>Delivery cadence</label>
        <Select
          id={`${uid}-cadence`}
          value={digestMode}
          onChange={(e) => setDigestMode(e.target.value as typeof digestMode)}
          disabled={readOnly}
          className="disabled:opacity-60"
        >
          {PLUGIN_SECURITY_DIGEST_MODES.map((m) => <option key={m} value={m}>{DIGEST_MODE_LABELS[m]}</option>)}
        </Select>
        <p className="text-xs text-fg-muted mt-1">
          Digests batch notifications and deliver them once per day/week instead of immediately.
        </p>
      </div>

      {!readOnly && (
        <div className="flex justify-end pt-2">
          <Button type="submit" variant="primary" loading={saving}>
            {!saving && <Save className="h-4 w-4" />}
            {saving ? 'Saving…' : 'Save preferences'}
          </Button>
        </div>
      )}
    </Card>
  );
}
