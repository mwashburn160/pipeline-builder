// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useObservabilityQuery } from '@/hooks/useObservabilityQuery';
import { Panel } from './Panel';

interface StatPanelProps {
  queryKey: string;
  title: string;
  span?: 3 | 4 | 6 | 8 | 9 | 12;
  format?: (v: number) => string;
}

function defaultFormat(v: number): string {
  if (Math.abs(v) >= 1000) return v.toLocaleString(undefined, { maximumFractionDigits: 0 });
  if (Math.abs(v) < 1 && v !== 0) return v.toFixed(2);
  return v.toFixed(0);
}

/**
 * Single big number from a Prometheus instant query (no
 * delta-vs-previous-period readout).
 */
export function StatPanel({ queryKey, title, span = 3, format = defaultFormat }: StatPanelProps) {
  const { data, loading, error } = useObservabilityQuery(queryKey);
  // Sum across all samples — most stat queries are already aggregated, but
  // a sum-over-empty result tolerates either single-series or zero-series
  // returns. Prometheus sends `NaN` / `+Inf` as strings (a 0/0 ratio): those
  // samples are skipped, not summed into a "NaN" stat.
  const values = ((data && 'samples' in data) ? data.samples : [])
    .map((s) => parseFloat(s.value))
    .filter((v) => Number.isFinite(v));
  const sum = values.reduce((acc, v) => acc + v, 0);
  const empty = !loading && !error && values.length === 0;

  return (
    <Panel title={title} span={span} loading={loading} error={error} empty={empty}>
      <div className="text-center">
        <div className="text-3xl font-bold text-fg tabular-nums">
          {format(sum)}
        </div>
      </div>
    </Panel>
  );
}
