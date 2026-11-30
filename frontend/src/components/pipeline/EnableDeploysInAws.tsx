// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useState } from 'react';
import { ExternalLink } from 'lucide-react';
import {
  cdkBootstrapCommand, MIN_CDK_BOOTSTRAP_VERSION, registryPullCredentialCommand, type EnableDeployLinkDto,
} from '@pipeline-builder/api-core/pipeline-runners';
import { HelpCodeBlock } from '@/components/help/HelpCodeBlock';
import { buttonClasses } from '@/components/ui/buttonClasses';
import { TAP_TARGET } from '@/components/ui/responsive';
import { usePolling } from '@/hooks/usePolling';

/**
 * How often a panel waiting for a runner to report `deploy:1` re-reads it. The
 * platform health-pings every active runner each minute and stores what its
 * pong lists, so a re-read every 30 s sees it within ~one ping of the stack
 * update finishing.
 */
export const ENABLE_DEPLOY_RECHECK_MS = 30_000;

/**
 * How long a panel keeps re-reading before it stops and offers "Check now": a
 * stack update that has not reported deploys in 30 minutes failed or was never
 * made, and polling forever kept a forgotten tab reading every 30 s.
 */
export const ENABLE_DEPLOY_RECHECK_LIMIT_MS = 30 * 60_000;

/**
 * Re-read `refetch` every {@link ENABLE_DEPLOY_RECHECK_MS} while `waiting`
 * (someone opened the console to turn deploys on and the runner has not
 * reported them yet), for at most {@link ENABLE_DEPLOY_RECHECK_LIMIT_MS}. The
 * caller stops it by passing `waiting: false` once the runner lists `deploy:1`.
 * `stopped` is true once the wait timed out; `checkNow` reads at once and
 * starts another wait.
 */
export function useRecheckWhileEnabling(waiting: boolean, refetch: () => unknown): { stopped: boolean; checkNow: () => void } {
  // Each wait is a round; `stoppedRound` is the round that timed out.
  const [round, setRound] = useState(0);
  const [stoppedRound, setStoppedRound] = useState<number | null>(null);
  // A wait that starts again (another runner opened after one timed out) is a
  // new round, so it polls instead of inheriting the old round's "stopped".
  const [prevWaiting, setPrevWaiting] = useState(waiting);
  if (waiting !== prevWaiting) {
    setPrevWaiting(waiting);
    if (waiting) setRound((r) => r + 1);
  }
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setStoppedRound(round), ENABLE_DEPLOY_RECHECK_LIMIT_MS);
    return () => clearTimeout(timer);
  }, [waiting, round]);
  const stopped = waiting && stoppedRound === round;
  usePolling(refetch, ENABLE_DEPLOY_RECHECK_MS, { enabled: waiting && !stopped, immediate: false });
  return {
    stopped,
    checkNow: () => {
      void refetch();
      setRound((r) => r + 1);
    },
  };
}

/**
 * "Enable deploys in AWS" for one of the org's own runners whose stack was set
 * up without `--enable-deploy`: the CloudFormation console's Update stack page
 * for its stack (in the operator's own AWS account — the platform holds no AWS
 * access), and the short checklist `setup-runner --enable-deploy` would run
 * first: the registry pull credential in the stack region and a current CDK
 * bootstrap in each region it deploys to. The parameters are listed too, for
 * a console that does not prefill them. `onOpened` starts the caller's
 * re-read (the runner reports `deploy:1` on its next health ping).
 */
export function EnableDeploysInAws({ runnerLabel, link, waiting, stopped = false, onCheckNow, onOpened, className = '' }: {
  runnerLabel: string;
  link: EnableDeployLinkDto;
  /** The console was opened and the runner has not reported deploys yet. */
  waiting: boolean;
  /** The wait timed out ({@link ENABLE_DEPLOY_RECHECK_LIMIT_MS}): the re-reads stopped. */
  stopped?: boolean;
  /** Read again now (and wait again) — offered once `stopped`. */
  onCheckNow?: () => void;
  onOpened: () => void;
  className?: string;
}) {
  const [showParams, setShowParams] = useState(false);
  return (
    <div className={['space-y-2 text-sm', className].filter(Boolean).join(' ')} data-testid="enable-deploy">
      <a
        href={link.consoleUrl}
        target="_blank"
        rel="noopener noreferrer"
        className={buttonClasses('secondary', 'sm', false, `max-sm:w-full ${TAP_TARGET}`)}
        onClick={onOpened}
        aria-label={`Enable deploys in AWS for ${runnerLabel} (opens the AWS console)`}
      >
        <ExternalLink className="w-4 h-4 mr-1 shrink-0" aria-hidden="true" />
        Enable deploys in AWS
      </a>
      <div className="rounded-md bg-surface-muted p-3 space-y-2 text-xs min-w-0" data-testid="enable-deploy-checklist">
        <p className="text-fg-muted">
          Opens the Update stack page of <code className="break-all">{link.stackName}</code> ({link.region}) in your AWS account.
          Before you update it:
        </p>
        <ol className="list-decimal ml-5 space-y-2">
          <li>
            <span>The deploy build pulls the pipeline&apos;s image with your registry pull credential, <code className="break-all">{link.registrySecretName}</code>, in {link.region}. Store it if you have not:</span>
            <HelpCodeBlock content={registryPullCredentialCommand(link.region)} language="bash" />
          </li>
          <li>
            <span>Every region it deploys to needs a CDK bootstrap (version {MIN_CDK_BOOTSTRAP_VERSION} or newer):</span>
            <HelpCodeBlock content={link.bootstrapRegions.map((r) => cdkBootstrapCommand(r)).join('\n')} language="bash" />
          </li>
          <li>
            On the console page keep <strong>Use existing template</strong>, check these parameters, then update the stack.{' '}
            <button type="button" className="action-link" aria-expanded={showParams} onClick={() => setShowParams(!showParams)}>
              {showParams ? 'Hide parameters' : 'Show parameters'}
            </button>
            {/* Always in the DOM (copyable, findable); collapsed by default to keep the card short. */}
            <ul className={showParams ? 'mt-1 space-y-0.5 font-mono break-all' : 'sr-only'} data-testid="enable-deploy-parameters">
              {Object.entries(link.parameters).map(([k, v]) => <li key={k}>{`${k}=${v}`}</li>)}
            </ul>
          </li>
        </ol>
        {waiting && !stopped && (
          <p className="text-fg-muted" role="status" data-testid="enable-deploy-waiting">
            Waiting for {runnerLabel} to report deploys enabled: it does on its next health check, about a minute after the stack update finishes.
          </p>
        )}
        {waiting && stopped && (
          <p className="text-fg-muted" role="status" data-testid="enable-deploy-stopped">
            Stopped checking after 30 minutes: {runnerLabel} has not reported deploys enabled. Check the stack update finished in CloudFormation, then{' '}
            <button type="button" className="action-link" onClick={onCheckNow}>Check now</button>.
          </p>
        )}
      </div>
    </div>
  );
}
