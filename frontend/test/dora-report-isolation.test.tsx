// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Isolation tests for the DoraReport component (the DORA tab body, extracted from
 * PipelineOverview). Covers the scope-control wiring + the environment datalist.
 * The page-level fetch/tab wiring is covered by dora-section.test.tsx.
 */

import { describe, it, expect, jest } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
let sparklineThrows = false;
jest.mock('../src/components/reports/DoraParts', () => {
  const actual = jest.requireActual('../src/components/reports/DoraParts') as Record<string, unknown> & { DoraTrendSparkline: (p: object) => React.ReactElement };
  return {
    ...actual,
    DoraTrendSparkline: (props: object) => {
      if (sparklineThrows) throw new Error('sparkline exploded');
      return actual.DoraTrendSparkline(props);
    },
  };
});
import { DoraReport } from '../src/components/reports/DoraReport';
import type { ExecutionCountRow } from '../src/types';
import type { DoraMetrics } from '../src/lib/api/domains/reporting';
import { at } from './helpers/at';

const execRow: ExecutionCountRow = {
  id: 'p1', project: 'Proj', organization: 'org-1', pipeline_name: 'Pipe One',
  total: 10, succeeded: 8, failed: 2, canceled: 0, first_execution: null, last_execution: null,
};

const doraScope = {
  pipelineId: '', environment: '',
  onPipelineChange: jest.fn<AnyFn>(), onEnvironmentChange: jest.fn<AnyFn>(),
  onEnvironmentCommit: jest.fn<AnyFn>(),
};

const baseProps = {
  loading: false,
  dora: null,
  doraTrend: [],
  pipelineOptions: [] as { id: string; name: string }[],
  executions: [] as ExecutionCountRow[],
  environmentOptions: [] as string[],
  deployments: [],
  deployPipelineSelected: false,
  markEnvironment: 'production',
  canMark: true,
  onMarkOutcome: jest.fn<AnyFn>().mockResolvedValue(undefined),
  doraScope,
};

describe('DoraReport (isolation)', () => {
  it('renders the scope controls (heading + pipeline/environment filters)', () => {
    render(<DoraReport {...baseProps} executions={[execRow]} />);
    expect(screen.getByText('DORA Metrics')).toBeInTheDocument();
    expect(screen.getByLabelText(/filter dora by pipeline/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/filter dora by environment/i)).toBeInTheDocument();
  });

  it('seeds the environment datalist with defaults merged with observed environments (deduped)', () => {
    const { container } = render(
      <DoraReport {...baseProps} executions={[execRow]} environmentOptions={['prod-eu', 'production']} />,
    );
    const options = [...container.querySelectorAll('#dora-environments option')].map((o) => o.getAttribute('value'));
    // Observed first, then defaults; "production" appears once (case-insensitive dedup).
    expect(options[0]).toBe('prod-eu');
    expect(options).toContain('staging');
    expect(options.filter((v) => v?.toLowerCase() === 'production')).toHaveLength(1);
  });

  it('shows the empty state when there is no DORA data for the scope', () => {
    render(<DoraReport {...baseProps} />);
    expect(screen.getByText('No DORA data for this scope')).toBeInTheDocument();
  });
});

const doraWithData: DoraMetrics = {
  window: { from: '2026-06-27T00:00:00.000Z', to: '2026-07-27T00:00:00.000Z' },
  filters: { pipelineId: 'p1', environment: null },
  headline: 'production',
  environments: [
    {
      environment: 'production',
      deploymentFrequency: { deployments: 4, perDay: 0.13, level: null, n: 4 },
      leadTime: { deployments: 4, medianSeconds: 300, p90Seconds: null, p95Seconds: null, level: 'elite', n: 4 },
      changeFailureRate: { rate: 25, deployTimeFailures: 1, postDeployFailures: 0, attempts: 4, level: 'medium', n: 4 },
    },
  ],
  meanTimeToRestore: { medianSeconds: null, incidents: 0, restored: 0, p90Seconds: null, p95Seconds: null, level: null, n: 0 },
  coverage: { registered: 2, deploying: 1, withoutDeploys: 0 },
};

const deployRow = {
  execution_id: 'exec-9', status: 'Succeeded',
  started_at: '2026-07-20T00:00:00.000Z', ended_at: '2026-07-20T00:05:00.000Z',
  duration_ms: 300000, failing_stage: null, failing_action: null,
};

describe('DoraReport — headline fallback + retention truncation', () => {
  it('falls back to the "no deploy-attributed environments" empty state when environments is empty', () => {
    render(
      <DoraReport
        {...baseProps}
        dora={{ ...doraWithData, environments: [] }}
      />,
    );
    // The scope controls + heading stay; the metric cards do not render.
    expect(screen.getByText('DORA Metrics')).toBeInTheDocument();
    expect(screen.getByText(/No deploy-attributed environments in this window/i)).toBeInTheDocument();
    expect(screen.queryByText('Deployment frequency')).not.toBeInTheDocument();
  });

  it('shows a truncation banner + Extend history CTA when the window was floored past the requested from', () => {
    // Requested from Jan 1, but the effective window starts Jun 27 → truncated.
    render(
      <DoraReport
        {...baseProps}
        dora={doraWithData}
        requestedFrom="2026-01-01"
      />,
    );
    expect(screen.getByText(/limited by your DORA retention/i)).toBeInTheDocument();
    // Window is Jun 27 → Jul 27 = 30 days.
    expect(screen.getByText(/Showing the last/i)).toHaveTextContent('30 days');
    const cta = screen.getByRole('link', { name: /extend history/i });
    expect(cta).toHaveAttribute('href', expect.stringContaining('highlight=dora_history_pack'));
  });

  it('reads the requested from as the server does (UTC day), not as local midnight', () => {
    // The server reads "2026-06-26" as 2026-06-26T00:00Z and floored it 27h
    // later, to the next calendar day: truncated. West of UTC, local midnight
    // is hours later, so a local-time parse saw less than a day and hid it.
    render(
      <DoraReport
        {...baseProps}
        dora={{ ...doraWithData, window: { ...doraWithData.window, from: '2026-06-27T03:00:00.000Z' } }}
        requestedFrom="2026-06-26"
      />,
    );
    expect(screen.getByText(/limited by your DORA retention/i)).toBeInTheDocument();
  });

  it('does NOT show the truncation banner when the window matches the request', () => {
    render(
      <DoraReport
        {...baseProps}
        dora={doraWithData}
        requestedFrom="2026-06-27"
      />,
    );
    expect(screen.queryByText(/limited by your DORA retention/i)).not.toBeInTheDocument();
  });
});

describe('DoraReport — performance bands', () => {
  it('shows the server-scored band on the deployment-frequency and MTTR cards too', () => {
    // The server scores all four metrics; the client type dropped `level` from
    // deployment frequency and MTTR, so only two cards ever showed a band.
    const env = at(doraWithData.environments, 0);
    render(
      <DoraReport
        {...baseProps}
        dora={{
          ...doraWithData,
          environments: [{
            ...env,
            deploymentFrequency: { ...env.deploymentFrequency, level: 'low' },
            leadTime: { ...env.leadTime, level: null },
            changeFailureRate: { ...env.changeFailureRate, level: null },
          }],
          meanTimeToRestore: { ...doraWithData.meanTimeToRestore, medianSeconds: 600, incidents: 1, restored: 1, level: 'high', n: 1 },
        }}
      />,
    );
    expect(screen.getByText('Low')).toBeInTheDocument();
    expect(screen.getByText('High')).toBeInTheDocument();
  });
});

describe('DoraReport — deploy list (mark failed/restored)', () => {
  it('prompts to pick a pipeline when none is scoped', () => {
    render(<DoraReport {...baseProps} dora={doraWithData} deployPipelineSelected={false} />);
    expect(screen.getByText(/Select a pipeline to list its deployments/i)).toBeInTheDocument();
  });

  it('lists deployments and fires onMarkOutcome from the row actions', async () => {
    const onMarkOutcome = jest.fn<AnyFn>().mockResolvedValue(undefined);
    render(
      <DoraReport
        {...baseProps}
        dora={doraWithData}
        deployments={[deployRow]}
        deployPipelineSelected
        markEnvironment="production"
        onMarkOutcome={onMarkOutcome}
      />,
    );
    expect(screen.getByText('exec-9')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /mark failed/i }));
    await waitFor(() => expect(onMarkOutcome).toHaveBeenCalledWith('exec-9', 'failed'));
    // The row's actions stay disabled until that save settles; clicking before
    // then is (correctly) ignored, so wait for them to come back.
    await waitFor(() => expect(screen.getByRole('button', { name: /mark restored/i })).toBeEnabled());

    fireEvent.click(screen.getByRole('button', { name: /mark restored/i }));
    await waitFor(() => expect(onMarkOutcome).toHaveBeenCalledWith('exec-9', 'restored'));
  });

  it('hides the mark actions when the viewer lacks permission (canMark=false)', () => {
    render(
      <DoraReport
        {...baseProps}
        dora={doraWithData}
        deployments={[deployRow]}
        deployPipelineSelected
        canMark={false}
      />,
    );
    expect(screen.getByText('exec-9')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /mark failed/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /mark restored/i })).not.toBeInTheDocument();
  });

  it('disables the mark actions with the reason under read-only impersonation', () => {
    const onMarkOutcome = jest.fn<AnyFn>().mockResolvedValue(undefined);
    render(
      <DoraReport
        {...baseProps}
        dora={doraWithData}
        deployments={[deployRow]}
        deployPipelineSelected
        markReadOnly
        onMarkOutcome={onMarkOutcome}
      />,
    );
    const failed = screen.getByRole('button', { name: /mark failed/i });
    expect(failed).toHaveAttribute('aria-disabled', 'true');
    expect(failed).toHaveAccessibleDescription(/read-only session/i);
    expect(screen.getByRole('button', { name: /mark restored/i })).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(failed);
    expect(onMarkOutcome).not.toHaveBeenCalled();
  });
});

describe('DoraReport — unknown lead time explained, and how it is counted', () => {
  const unknownLead: DoraMetrics = {
    ...doraWithData,
    environments: [{
      ...doraWithData.environments[0]!,
      leadTime: { deployments: 0, medianSeconds: null, p90Seconds: null, p95Seconds: null, level: null, n: 0, unknownReasons: { no_token: 3, rate_limited: 1 } },
    }],
  };

  it('names the commonest reason under "unknown" and gives every reason\'s fix in the tooltip', async () => {
    render(<DoraReport {...baseProps} dora={unknownLead} />);
    expect(screen.getByText('unknown')).toBeInTheDocument();
    expect(screen.getByText('Why: No SCM token (+1 more)')).toBeInTheDocument();
    const card = screen.getByText('Lead time').closest('[role="group"]') as HTMLElement;
    fireEvent.focus(card);
    await waitFor(() => expect(screen.getByRole('tooltip')).toHaveTextContent(/No SCM token \(3 deploys\): Store a github-token secret/));
    expect(screen.getByRole('tooltip')).toHaveTextContent(/SCM rate-limited \(1 deploy\)/);
  });

  it('keeps the generic copy when no reason was recorded (older backend)', () => {
    render(<DoraReport {...baseProps} dora={{ ...unknownLead, environments: [{ ...unknownLead.environments[0]!, leadTime: { ...unknownLead.environments[0]!.leadTime, unknownReasons: undefined } }] }} />);
    expect(screen.getByText('No resolved commit times')).toBeInTheDocument();
  });

  it('links "How these are counted" under the cards to the DORA help topic', () => {
    render(<DoraReport {...baseProps} dora={doraWithData} />);
    expect(screen.getByRole('link', { name: 'How these are counted' })).toHaveAttribute('href', '/dashboard/help#topic-dora-metrics');
  });
});

describe('DoraReport — a crashing trend chart is contained', () => {
  it('replaces only the sparkline with a Retry card; the cards and deploy list stay', () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    sparklineThrows = true;
    try {
      const doraTrend = [{ bucket: '2026-07-20', deployments: 2, total: 2, failed: 0, postDeployFailures: 0 }];
      render(<DoraReport {...baseProps} dora={doraWithData} doraTrend={doraTrend as never} />);
      const alert = screen.getByRole('alert');
      expect(alert).toHaveTextContent('Deployment trend could not be displayed');
      expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    } finally {
      sparklineThrows = false;
    }
  });
});
