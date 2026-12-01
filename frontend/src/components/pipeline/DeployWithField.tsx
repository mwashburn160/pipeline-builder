// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * "Deploy with" — the create form's review of WHERE a pipeline not created yet
 * would deploy (Create and deploy). The runners are judged by the server
 * against the CodePipeline name the draft will get (`GET /pipelines/deploy-targets`):
 *  - one deployable runner: shown read-only, it is the one;
 *  - several: a dropdown defaulting to the runner the person last deployed
 *    through (the server's answer — their own deploy history, so it follows
 *    them across devices);
 *  - none: "No runner can deploy yet" — the deploy panel's NoDeployableRunner
 *    (each runner's reason, Enable deploys in AWS for the org's own runners
 *    that have deploys off, re-read until one can, and the setup command).
 * A runner with several allowed regions adds a region choice.
 *
 * Deploying needs an MFA-grade session (the deploys route requires assurance 2
 * and a step-up): below it the field says so, links to setting MFA up, reads no
 * targets and reports no choice — Create and deploy stays disabled, Create only
 * still works.
 *
 * `onBlockedReason` reports, in a few words, why there is no choice yet (the
 * create split button shows it under its disabled Create and deploy), or null
 * once there is one.
 */

import { useEffect, useEffectEvent, useId, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { NoDeployableRunner } from '@/components/pipeline/NoDeployableRunner';
import { Callout } from '@/components/ui/Callout';
import { FormField } from '@/components/ui/FormField';
import { LoadingSpinner } from '@/components/ui/Loading';
import { RetryError } from '@/components/ui/RetryError';
import { Select } from '@/components/ui/Select';
import { useDebounce } from '@/hooks/useDebounce';
import { useFetch } from '@/hooks/useFetch';
import { useSessionAssurance } from '@/hooks/useSessionAssurance';
import api from '@/lib/api';
import type { DeployTargetRunnerDto } from '@pipeline-builder/api-core/pipeline-runners';
import { soleEntry } from '@/lib/arrays';
import { formatError } from '@/lib/constants';
import { DEPLOY_TARGET_REASON_COPY, deployTargetLabel } from '@/lib/pipeline-deploys';
import { connectorSecondary, RUNNERS_UNAVAILABLE_COPY } from '@/lib/pipeline-runners';
import { SECURITY_HREF } from '@/lib/security-links';

/** What decides a draft's CodePipeline name: its project, and an explicit pipeline name when it has one. */
export interface PipelineDraftName {
  project: string;
  pipelineName?: string;
}

/** The runner and region Create and deploy will use. */
export interface DeployWithChoice {
  runnerId: string;
  region: string;
  /** "<label> (<region>)[, shared by …]" — what the step-up dialog names. */
  label: string;
  /** The connector's name (the deploy summary above the create buttons). */
  runnerLabel: string;
  /** Its "<account id> · <home region>" (the summary's secondary line), null until known. */
  runnerSecondary: string | null;
}

/** How long a draft's name must hold still before its targets are read. */
const DRAFT_SETTLE_MS = 400;

/**
 * Report a create tab's draft name to the modal whenever it changes (by value:
 * a new object with the same fields reports nothing).
 */
export function useReportDraftName(onChange: ((d: PipelineDraftName | null) => void) | undefined, draft: PipelineDraftName | null): void {
  const key = draft ? `${draft.project}\u0000${draft.pipelineName ?? ''}` : '';
  const onChangeRef = useRef(onChange);
  useEffect(() => { onChangeRef.current = onChange; });
  useEffect(() => {
    if (!key) { onChangeRef.current?.(null); return; }
    const [project, pipelineName] = key.split('\u0000');
    onChangeRef.current?.({ project: project!, ...(pipelineName ? { pipelineName } : {}) });
  }, [key]);
}

/** A connector as Deploy with lists it: its name, its AWS account, and whose it is when shared. */
export function targetLabel(r: Pick<DeployTargetRunnerDto, 'label' | 'awsAccountId' | 'awsHomeRegion' | 'isOwn' | 'ownerOrgName'>): string {
  // A <select> option is one line: the name, then the secondary "<account> · <home region>".
  const secondary = connectorSecondary(r);
  return `${r.label}${secondary ? ` — ${secondary}` : ''}${!r.isOwn && r.ownerOrgName ? ` (shared by ${r.ownerOrgName})` : ''}`;
}

export function DeployWithField({ draft, onChange, onBlockedReason, disabled = false }: {
  draft: PipelineDraftName | null;
  onChange: (choice: DeployWithChoice | null) => void;
  onBlockedReason?: (reason: string | null) => void;
  disabled?: boolean;
}) {
  const headingId = useId();
  // The token's own `aal` claim (what the deploys route checks); null until mounted.
  const aal = useSessionAssurance(null);
  const mfaReady = aal === 2;
  const settled = useDebounce(draft ? `${draft.project}\u0000${draft.pipelineName ?? ''}` : '', DRAFT_SETTLE_MS);
  const targets = useFetch(async (signal) => {
    if (!settled || !mfaReady) return null;
    const [project, pipelineName] = settled.split('\u0000');
    const res = await api.getNewPipelineDeployTargets({ project: project!, ...(pipelineName ? { pipelineName } : {}) }, { signal });
    return res?.data ?? null;
  }, [settled, mfaReady]);
  const t = targets.data;
  const [picked, setPicked] = useState<string | null>(null);
  const [pickedRegion, setPickedRegion] = useState<string | null>(null);

  const deployable = useMemo(() => (t?.runners ?? []).filter((r) => r.deployable), [t]);
  const runnerId = (picked && deployable.some((r) => r.id === picked) ? picked : null)
    ?? soleEntry(deployable)?.id
    ?? (deployable.some((r) => r.id === t?.lastUsedRunnerId) ? t!.lastUsedRunnerId : null);
  const selected = deployable.find((r) => r.id === runnerId) ?? null;
  const region = selected ? (pickedRegion && selected.regions.includes(pickedRegion) ? pickedRegion : selected.regions[0] ?? null) : null;

  // Only a choice for the draft as it is NOW: a name still settling has no answer yet.
  const current = !!draft && settled === `${draft.project}\u0000${draft.pipelineName ?? ''}`;
  const choiceKey = mfaReady && current && t?.available && selected && region ? `${selected.id}\u0000${region}` : '';
  // Reported when the choice (as `choiceKey` spells it) changes.
  const reportChoice = useEffectEvent(() => {
    onChange(choiceKey && selected && region ? { runnerId: selected.id, region, label: deployTargetLabel(selected, region), runnerLabel: selected.label, runnerSecondary: connectorSecondary(selected) } : null);
  });
  useEffect(() => { reportChoice(); }, [choiceKey]);

  let body;
  let blocked: string | null = null;
  if (aal === 1) {
    blocked = 'Deploying needs MFA';
    body = (
      <Callout variant="warning" title="Deploying needs MFA.">
        <p>
          Deploying runs behind a two-factor sign-in. Add a passkey or an authenticator app, then sign in again with it —{' '}
          <Link href={SECURITY_HREF} className="action-link">set it up</Link>. Create only saves the pipeline meanwhile.
        </p>
      </Callout>
    );
  } else if (!draft) {
    blocked = 'The configuration needs a project first';
    body = <p className="text-xs text-fg-subtle">Once the configuration has a project, this shows which pipeline runner deploys it.</p>;
  } else if (targets.error && !t) {
    blocked = "Couldn't check which pipeline runners can deploy it";
    body = <RetryError message={formatError(targets.error, 'Could not check which pipeline runners can deploy it')} onRetry={targets.refetch} />;
  } else if (!current || !t) {
    blocked = 'Checking which pipeline runners can deploy it…';
    body = <p className="text-xs text-fg-muted flex items-center gap-2"><LoadingSpinner size="sm" label={null} /> Checking which pipeline runners can deploy it…</p>;
  } else if (!t.available) {
    const c = RUNNERS_UNAVAILABLE_COPY[t.unavailableReason ?? 'paused'];
    blocked = c.title.replace(/\.$/, '');
    body = <Callout variant="warning" title={c.title}>{c.body}</Callout>;
  } else if (deployable.length === 0) {
    blocked = 'No runner can deploy it yet';
    body = (
      <NoDeployableRunner targets={t} onRecheck={targets.refetch} title="No runner can deploy yet.">
        <p className="mt-2">Create only saves it; deploy it from its page once a runner can.</p>
      </NoDeployableRunner>
    );
  } else {
    if (!choiceKey) blocked = 'Choose a pipeline runner under "Deploy with"';
    body = (
      <div className="flex flex-wrap gap-3">
        {deployable.length === 1 ? (
          <p className="text-sm text-fg min-w-0 break-words" data-testid="deploy-with-runner">
            {deployTargetLabel(deployable[0]!, region ?? deployable[0]!.regions[0] ?? '')}
          </p>
        ) : (
          <FormField label="Pipeline runner">
            <Select className="max-sm:text-base" value={runnerId ?? ''} disabled={disabled}
              onChange={(e) => { setPicked(e.target.value || null); setPickedRegion(null); }}>
              <option value="">Choose a runner…</option>
              {t.runners.map((r) => (
                <option key={r.id} value={r.id} disabled={!r.deployable}>
                  {targetLabel(r)}
                  {!r.deployable && r.reason ? ` — ${DEPLOY_TARGET_REASON_COPY[r.reason]}` : ''}
                </option>
              ))}
            </Select>
          </FormField>
        )}
        {selected && selected.regions.length > 1 && (
          <FormField label="Region">
            <Select className="max-sm:text-base" value={region ?? ''} disabled={disabled} onChange={(e) => setPickedRegion(e.target.value)}>
              {selected.regions.map((r) => <option key={r} value={r}>{r}</option>)}
            </Select>
          </FormField>
        )}
      </div>
    );
  }

  // Reported when the reason changes.
  const reportBlocked = useEffectEvent(() => onBlockedReason?.(blocked));
  useEffect(() => { reportBlocked(); }, [blocked]);

  return (
    <section aria-labelledby={headingId} className="mt-4 pt-4 border-t border-default space-y-2" data-testid="deploy-with">
      <h3 id={headingId} className="text-sm font-medium text-fg-muted">Deploy with</h3>
      {body}
    </section>
  );
}
