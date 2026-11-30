// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { DASHBOARD_VISIBILITIES, pickableDashboardVisibilities, type DashboardVisibility } from '@/types/observability';
import { useState, useId } from 'react';
import { useRouter } from 'next/router';
import { useAuthGuard } from '@/hooks/useAuthGuard';
import { AccessDenied } from '@/components/ui/AccessDenied';
import { LoadingPage } from '@/components/ui/Loading';
import { DashboardLayout } from '@/components/ui/DashboardLayout';
import { Button } from '@/components/ui/Button';
import { LinkButton } from '@/components/ui/LinkButton';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { Textarea } from '@/components/ui/Textarea';
import api from '@/lib/api';
import { useMutation } from '@/hooks/useMutation';

/**
 * Create-dashboard page. Captures the metadata (name / description /
 * visibility) and posts an empty dashboard; the editor handles panel-add
 * afterwards. Two-step rather than one because the editor needs a known
 * dashboard id to PUT against, and bundling create+save would require an
 * "empty dashboard with no panels" intermediate state in the API.
 */
export default function NewDashboardPage() {
  const uid = useId();
  // View on `dashboards:read`; the actual create action is a `dashboards:write`
  // capability gated via `can()`, which reports false under read-only
  // impersonation so the Create button disables (superadmins bypass).
  const { accessDenied, isReady, isAuthenticated, isSuperAdmin, can } = useAuthGuard();
  const canWrite = can('dashboards:write');
  const router = useRouter();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [visibility, setVisibility] = useState<DashboardVisibility>('private');
  const create = useMutation({
    fn: async (draftName: string) => {
      const res = await api.createDashboard({
        name: draftName,
        description: description.trim() ? description.trim() : null,
        visibility,
        panels: [],
      });
      const id = res.data?.dashboard.id;
      if (!id) throw new Error('Server returned no dashboard id');
      return id;
    },
    toast: { success: 'Dashboard created', error: true },
    onSuccess: (id) => { void router.push(`/dashboard/observability/${id}/edit`); },
  });
  const submitting = create.pending;

  const onCreate = async () => {
    if (!name.trim() || !canWrite) return;
    await create.run(name.trim());
  };

  if (accessDenied) return <AccessDenied denial={accessDenied} />;
  if (!isReady || !isAuthenticated) return <LoadingPage />;

  return (
    <DashboardLayout title="New dashboard" subtitle="Create an empty dashboard, then add panels in the editor.">
      <div className="max-w-xl rounded-lg border border-default bg-surface p-5 space-y-4">
        <div>
          <label className="block text-xs font-medium text-fg-muted mb-1" htmlFor={`${uid}-name`}>Name <span className="text-danger">*</span></label>
          <Input id={`${uid}-name`}
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. My team's plugin uptake"
            autoFocus
          />
        </div>
        <div>
          <label className="block text-xs font-medium text-fg-muted mb-1" htmlFor={`${uid}-description`}>Description</label>
          <Textarea id={`${uid}-description`}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            rows={3}
            placeholder="One sentence about what this dashboard surfaces."
          />
        </div>
        <div>
          <label className="block text-xs font-medium text-fg-muted mb-1" htmlFor={`${uid}-visibility`}>Visibility</label>
          <Select id={`${uid}-visibility`}
            value={visibility}
            onChange={(e) => setVisibility(e.target.value as typeof visibility)}
          >
            {pickableDashboardVisibilities(isSuperAdmin, visibility).map((v) => (
              <option key={v} value={v}>{DASHBOARD_VISIBILITIES[v].label}</option>
            ))}
          </Select>
        </div>
        <div className="flex justify-end gap-2 pt-2">
          <LinkButton
            href="/dashboard/observability"
            variant="secondary"
            size="sm"
          >
            Cancel
          </LinkButton>
          <Button
            variant="primary"
            size="sm"
            onClick={() => void onCreate()}
            disabled={submitting || !name.trim()}
            disabledReason={canWrite ? undefined : 'Read-only — requires dashboards:write'}
          >
            {submitting ? 'Creating…' : 'Create & add panels'}
          </Button>
        </div>
      </div>
    </DashboardLayout>
  );
}
