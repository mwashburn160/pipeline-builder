// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useEffectEvent, useId, useRef, useState } from 'react';
import Link from 'next/link';
import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import { Callout } from '@/components/ui/Callout';
import { Checkbox } from '@/components/ui/Checkbox';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { ErrorAlert } from '@/components/ui/ErrorAlert';
import { LoadingSpinner } from '@/components/ui/Loading';
import api from '@/lib/api';
import { useMutation } from '@/hooks/useMutation';
import { runnerErrorCopy } from '@/lib/pipeline-runners';
import { RunnerChoice, useRunnerChoice, type RegisterRunner } from '@/components/pipeline/RunnerChoice';
import type { PipelineDeployment, RunnerLinkDto, RunnerLinkStatus } from '@/lib/api/domains/pipelines';
import type { Pipeline } from '@/types';
import { soleEntry } from '@/lib/arrays';

/** The pipeline fields the register form needs — the page drains the rest. */
export type PipelineConfig = Pick<Pipeline, 'pipelineName' | 'project' | 'organization' | 'id'>;

/** How often, and how many times, the dialog reads the link probe's outcome. */
export const LINK_POLL_MS = 2000;
export const LINK_POLL_TRIES = 30;

/** What the dialog says once the registration landed and the link probe settled (or was given up on). */
interface LinkOutcome { variant: 'success' | 'warning' | 'info'; title: string; body?: string }

/** The registered state: the row, and the runner the link probe asked (null: every eligible one). */
interface Registered { row: PipelineDeployment; runnerLink: RunnerLinkStatus | null; picked: RegisterRunner | null }

/**
 * The sentence for a settled link probe. A picked runner that missed while the
 * pipeline stays linked to another one says so — the server keeps that link.
 */
export function linkOutcome(link: Pick<RunnerLinkDto, 'status' | 'runner' | 'detail'>, picked: Pick<RegisterRunner, 'id' | 'label'> | null): LinkOutcome {
  const pickedName = picked?.label ?? 'No pipeline runner';
  if (link.status === 'linked' && link.runner) {
    if (picked && link.runner.id !== picked.id) {
      return {
        variant: 'warning',
        title: `${picked.label} did not find this pipeline in its AWS account.`,
        body: `It stays linked to ${link.runner.label}, which runs still go through.`,
      };
    }
    return { variant: 'success', title: `Registered and linked to ${link.runner.label}.`, body: 'Runs started here go straight to it.' };
  }
  const code = link.detail?.errorCode;
  if (link.status === 'ambiguous') {
    const c = runnerErrorCopy(code ?? 'AMBIGUOUS_RUNNER');
    return { variant: 'warning', title: `Registered, but not linked: ${c.title}`, body: c.body };
  }
  if (code && code !== 'PIPELINE_NOT_FOUND' && code !== 'NO_RUNNER') {
    const c = runnerErrorCopy(code);
    return { variant: 'warning', title: `Registered, but not linked: ${c.title}`, body: c.body };
  }
  return {
    variant: 'warning',
    title: `Registered, but ${pickedName} did not find this pipeline in its AWS account.`,
    body: 'Its reports start with its first pipeline event. Check that it was deployed into that runner\'s account; Run looks for its runner again on the next run.',
  };
}

/**
 * Modal to register (upsert) a deployment for one of the org's pipelines, with
 * the pipeline runner to link it through:
 *  - exactly one runner (e.g. only `default`) → asks to register with it;
 *  - several → lists them and asks which one (an unreachable one can't be picked);
 *  - none, runners paused, or the list can't be read → says which, and
 *    registers without one (a runner links it when it finds the pipeline).
 * A never-deployed pipeline is steered to Deploy: registering it would make the
 * dashboard treat it as deployed. After registering, the dialog follows the
 * link probe and says whether the runner found the pipeline.
 */
export function RegisterDeploymentModal({
  configs, onClose, onRegistered, initialPipelineId, lockPipeline = false, onDeployInstead, onLinked,
}: {
  configs: PipelineConfig[];
  onClose: () => void;
  /** Called once the registration landed (the dialog stays open to show the link outcome). */
  onRegistered: (row: PipelineDeployment) => void;
  /** The pipeline the form opens on (the pipeline page's Register deployment link). */
  initialPipelineId?: string;
  /** Show the pipeline as text, not a picker (opened from that pipeline's page). */
  lockPipeline?: boolean;
  /** "Deploy it instead" for a never-deployed pipeline; default: a link to its page. */
  onDeployInstead?: () => void;
  /**
   * Register and run (Run pipeline on an unregistered pipeline): called once the
   * registration linked the pipeline to the chosen runner — the caller starts
   * the run. Not called when no runner linked it; the dialog says why.
   */
  onLinked?: () => void;
}) {
  const uid = useId();
  const [pipelineId, setPipelineId] = useState(initialPipelineId ?? '');
  const [region, setRegion] = useState('');
  const [regionTouched, setRegionTouched] = useState(false);
  const [stackName, setStackName] = useState('');
  const [deployedElsewhere, setDeployedElsewhere] = useState(false);
  const [registered, setRegistered] = useState<Registered | null>(null);

  const selected = configs.find((c) => c.id === pipelineId);
  const choice = useRunnerChoice(pipelineId);
  const { facts, runner, needsPick } = choice;
  const neverDeployed = !!facts && !facts.registered && !facts.hasEvents;
  const blockedNeverDeployed = neverDeployed && !deployedElsewhere;
  const effectiveRegion = regionTouched ? region : (soleEntry(runner?.regions ?? []) ?? region);

  const register = useMutation({
    fn: async (config: PipelineConfig, picked: RegisterRunner | null) => {
      const res = await api.registerPipelineDeployment({
        pipelineId: config.id,
        pipelineName: config.pipelineName || config.id,
        ...(effectiveRegion.trim() ? { region: effectiveRegion.trim() } : {}),
        ...(config.project ? { project: config.project } : {}),
        ...(config.organization ? { organization: config.organization } : {}),
        ...(stackName.trim() ? { stackName: stackName.trim() } : {}),
        ...(picked ? { runnerId: picked.id } : {}),
      });
      if (!res.success || !res.data) throw new Error(res.message || 'Failed to register deployment');
      return { row: res.data.registry, runnerLink: res.data.runnerLink ?? null, picked };
    },
    errorFallback: 'Failed to register deployment',
    onSuccess: (r) => { setRegistered(r); onRegistered(r.row); },
  });
  const { pending: submitting, error: err, setError: setErr } = register;

  const handleSubmit = async () => {
    setErr(null);
    if (!pipelineId) {
      setErr('Select a pipeline to register.');
      return;
    }
    if (!selected) {
      setErr('Selected pipeline is no longer available. Refresh and try again.');
      return;
    }
    if (blockedNeverDeployed) {
      setErr('This pipeline is not deployed yet. Deploy it instead, or confirm it was deployed another way.');
      return;
    }
    if (needsPick) {
      setErr('Choose the pipeline runner to register this pipeline with.');
      return;
    }
    await register.run(selected, runner);
  };

  if (registered) {
    return <RegisteredStep pipelineId={pipelineId} registered={registered} onClose={onClose} onLinked={onLinked} />;
  }

  const andRun = onLinked ? ' and run' : '';
  const submitLabel = submitting ? 'Registering…' : runner ? `Register with ${runner.label}${andRun}` : `Register${andRun}`;
  const pipelineLabel = selected?.pipelineName || pipelineId;

  return (
    <Modal
      title={onLinked ? 'Register and run' : 'Register deployment'}
      onClose={() => submitting ? undefined : onClose()}
      maxWidth="max-w-lg"
      footer={
        <div className="flex items-center justify-end gap-2">
          <Button variant="secondary" onClick={onClose} disabled={submitting}>Cancel</Button>
          <Button onClick={handleSubmit} disabled={submitting || !pipelineId || choice.loading || needsPick || blockedNeverDeployed}>
            {submitLabel}
          </Button>
        </div>
      }
    >
      <div className="space-y-4 text-sm">
        {onLinked && (
          <p className="text-fg-muted">
            This pipeline isn&apos;t registered, so its runs aren&apos;t recorded. Register it with a pipeline runner; it runs once that runner finds it.
          </p>
        )}
        {lockPipeline && selected ? (
          <p className="text-fg">Pipeline: <strong>{pipelineLabel}</strong></p>
        ) : (
          <div>
            <label className="label" htmlFor={`${uid}-pipeline`}>Pipeline</label>
            <Select
              id={`${uid}-pipeline`}
              value={pipelineId}
              onChange={(e) => { setPipelineId(e.target.value); setDeployedElsewhere(false); setErr(null); }}
              disabled={submitting}
            >
              <option value="">Select a pipeline…</option>
              {configs.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.pipelineName || c.id}{c.project ? ` — ${c.project}` : ''}
                </option>
              ))}
            </Select>
            {configs.length === 0 && (
              <p className="text-xs text-fg-muted mt-1">
                No pipeline configurations found. Create a pipeline first.
              </p>
            )}
          </div>
        )}

        {pipelineId && neverDeployed && (
          <Callout variant="warning" title="This pipeline is not deployed yet.">
            <p>
              Registering does not deploy it, and once it is registered the dashboard treats it as deployed: it can no
              longer be deployed through a pipeline runner from here. Register it only if it was deployed another way
              (CDK, CI).
            </p>
            <p className="mt-2">
              {onDeployInstead
                ? <Button type="button" size="sm" variant="secondary" onClick={onDeployInstead}>Deploy it instead</Button>
                : <Link href={`/dashboard/pipelines/${encodeURIComponent(pipelineId)}`} className="action-link">Deploy it instead</Link>}
            </p>
            <label className="mt-2 flex items-center gap-2">
              <Checkbox checked={deployedElsewhere} onChange={(e) => { setDeployedElsewhere(e.target.checked); setErr(null); }} disabled={submitting} />
              It was deployed another way (CDK, CI)
            </label>
          </Callout>
        )}

        {pipelineId && (
          <RunnerChoice
            mode="register"
            uid={uid}
            state={choice}
            pipelineLabel={pipelineLabel}
            disabled={submitting}
          />
        )}

        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="label" htmlFor={`${uid}-region-optional`}>Region <span className="text-fg-subtle">(optional)</span></label>
            <Input
              id={`${uid}-region-optional`}
              type="text"
              value={effectiveRegion}
              onChange={(e) => { setRegion(e.target.value); setRegionTouched(true); }}
              placeholder="us-east-1"
              className="text-sm"
              list={runner && runner.regions.length > 1 ? `${uid}-regions` : undefined}
              disabled={submitting}
            />
            {runner && runner.regions.length > 1 && (
              <datalist id={`${uid}-regions`}>
                {runner.regions.map((r) => <option key={r} value={r} />)}
              </datalist>
            )}
          </div>
          <div>
            <label className="label" htmlFor={`${uid}-stack-name-optional`}>Stack name <span className="text-fg-subtle">(optional)</span></label>
            <Input
              id={`${uid}-stack-name-optional`}
              type="text"
              value={stackName}
              onChange={(e) => setStackName(e.target.value)}
              placeholder="my-pipeline-stack"
              className="text-sm"
              disabled={submitting}
            />
          </div>
        </div>
        <p className="text-xs text-fg-muted">
          Registering maps this pipeline&apos;s stable id to its deployment so execution events report against it, and links it to the chosen runner once that runner finds it in its AWS account. Re-registering the same pipeline updates the existing record.
        </p>
        {err && (
          <ErrorAlert message={err} />
        )}
      </div>
    </Modal>
  );
}

/** After registering: follow the link probe until it settles, then say what it found. */
function RegisteredStep({ pipelineId, registered, onClose, onLinked }: { pipelineId: string; registered: Registered; onClose: () => void; onLinked?: () => void }) {
  const { runnerLink, picked } = registered;
  const [outcome, setOutcome] = useState<LinkOutcome | null>(() => {
    if (runnerLink === 'checking') return null;
    if (runnerLink === 'linked') return { variant: 'success', title: picked ? `Registered and linked to ${picked.label}.` : 'Registered; it was already linked to its runner.' };
    return { variant: 'info', title: 'Registered.', body: 'No pipeline runner was asked to link it now; one links it when it finds the pipeline.' };
  });

  useEffect(() => {
    if (runnerLink !== 'checking') return undefined;
    const ctrl = new AbortController();
    let tries = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const giveUp = () => setOutcome({ variant: 'info', title: 'Registered. The runner is still looking for it.', body: 'The pipeline page shows the outcome.' });
    const poll = async () => {
      tries += 1;
      try {
        const res = await api.getPipelineRunnerLink(pipelineId, { signal: ctrl.signal });
        if (ctrl.signal.aborted) return;
        const link = res.data;
        if (link && link.status !== 'checking') {
          setOutcome(linkOutcome(link, picked));
          return;
        }
      } catch {
        if (ctrl.signal.aborted) return;
        giveUp();
        return;
      }
      if (tries >= LINK_POLL_TRIES) { giveUp(); return; }
      timer = setTimeout(() => { void poll(); }, LINK_POLL_MS);
    };
    timer = setTimeout(() => { void poll(); }, LINK_POLL_MS);
    return () => { ctrl.abort(); if (timer) clearTimeout(timer); };
  }, [pipelineId, runnerLink, picked]);

  // Register and run: start the run once the chosen runner linked it (once).
  const linkedNow = outcome?.variant === 'success';
  const ran = useRef(false);
  const startRun = useEffectEvent(() => {
    if (ran.current || !onLinked) return;
    ran.current = true;
    onLinked();
  });
  useEffect(() => {
    if (linkedNow) startRun();
  }, [linkedNow]);

  return (
    <Modal
      title={onLinked ? 'Register and run' : 'Register deployment'}
      onClose={onClose}
      maxWidth="max-w-lg"
      footer={<div className="flex justify-end"><Button onClick={onClose}>Done</Button></div>}
    >
      <div className="space-y-3 text-sm">
        {outcome ? (
          <Callout variant={outcome.variant} title={outcome.title}>{outcome.body}</Callout>
        ) : (
          <p className="flex items-center gap-2 text-fg" role="status">
            <LoadingSpinner size="sm" label={null} />
            Registered. Checking whether {picked ? picked.label : 'a pipeline runner'} finds it in its AWS account…
          </p>
        )}
      </div>
    </Modal>
  );
}
