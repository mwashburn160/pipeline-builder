// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useState, type ReactNode } from 'react';
import Link from 'next/link';
import type { DeployTargetsBaseDto } from '@pipeline-builder/api-core/pipeline-runners';
import { EnableDeploysInAws, useRecheckWhileEnabling } from '@/components/pipeline/EnableDeploysInAws';
import { Callout } from '@/components/ui/Callout';
import { CodeBlock } from '@/components/ui/CodeBlock';
import { DEPLOY_SETUP_COMMAND, DEPLOY_TARGET_REASON_COPY } from '@/lib/pipeline-deploys';
import { PIPELINE_RUNNERS_HREF } from '@/lib/pipeline-runners';

/**
 * Why no eligible runner can deploy, how to turn deploys on (the AWS console
 * for the caller's own runners, else the setup command), and where runners are
 * managed — the deploy panel's and the create review's ("Deploy with") one
 * explanation. Mounted only while no runner can deploy: once "Enable deploys
 * in AWS" is opened it re-reads the targets (`onRecheck`) until one can (then
 * the caller replaces it) or the wait times out ("Check now").
 */
export function NoDeployableRunner({ targets, onRecheck, title = 'No pipeline runner can deploy this pipeline.', children }: {
  targets: Pick<DeployTargetsBaseDto, 'runners' | 'setupCommand'>;
  /** Re-read the targets. */
  onRecheck: () => unknown;
  title?: string;
  /** A closing line of the caller's own (e.g. what Create only does meanwhile). */
  children?: ReactNode;
}) {
  // "Enable deploys in AWS" was opened: re-read until a runner reports deploy:1.
  const [enabling, setEnabling] = useState(false);
  const recheck = useRecheckWhileEnabling(enabling, onRecheck);
  // The setup command only helps a runner that has deploys off or is outdated
  // (or when there is none). For e.g. a prefix mismatch, deploys are already on:
  // offering `--enable-deploy` again sent operators to re-run a setup that
  // changes nothing — each runner's reason line says what to do instead.
  const setupHelps = targets.runners.length === 0
    || targets.runners.some((r) => !r.reason || r.reason === 'deploy_not_enabled' || r.reason === 'update_required');
  // The caller's own runners with deploys off: turned on in the AWS console, no CLI needed.
  const enableable = targets.runners.filter((r) => r.enableDeploy);
  return (
    <Callout variant="warning" title={title}>
      {targets.runners.length === 0 ? (
        <p>Your organization has no pipeline runner that serves this pipeline. A runner in your AWS account deploys pipelines into that account once deploys are enabled on it.</p>
      ) : (
        <ul className="list-disc ml-5 space-y-0.5" data-testid="deploy-no-runner-reasons">
          {targets.runners.map((r) => (
            <li key={r.id}>
              <strong>{r.label}</strong>{!r.isOwn && r.ownerOrgName ? ` (shared by ${r.ownerOrgName})` : ''}: {r.reason ? DEPLOY_TARGET_REASON_COPY[r.reason] : 'It cannot deploy this pipeline'}.
            </li>
          ))}
        </ul>
      )}
      {enableable.map((r) => (
        <EnableDeploysInAws
          key={r.id} className="mt-2" runnerLabel={r.label} link={r.enableDeploy!}
          waiting={enabling} stopped={recheck.stopped} onCheckNow={recheck.checkNow} onOpened={() => setEnabling(true)}
        />
      ))}
      {setupHelps && (
        <>
          <p className="mt-2">{enableable.length > 0 ? 'Or turn deploys on' : 'Turn deploys on for a runner'} by re-running its setup in the runner&apos;s AWS account:</p>
          <CodeBlock code={targets.setupCommand || DEPLOY_SETUP_COMMAND} language="bash" />
        </>
      )}
      {children}
      <p className="mt-1"><Link href={PIPELINE_RUNNERS_HREF} className="action-link">Manage pipeline runners</Link></p>
    </Callout>
  );
}
