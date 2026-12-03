// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Loki's ingestion limits are sized for the WHOLE JSON record per line.
 *
 * Alloy stores each service's full record (message plus every field), measured
 * at ~8x the bytes of the message alone. The old 10/20 MB/s tenant limit and
 * Loki's 3 MB/s default per-stream limit would start rejecting a busy service's
 * lines (loki_discarded_samples_total{reason="rate_limited"|
 * "per_stream_rate_limit"}), so both are raised, and an oversized line (a long
 * stack trace) is truncated rather than dropped. The same values on every target.
 */
import { describe, it, expect } from '@jest/globals';
import { parse } from 'yaml';
import { read } from '../src/index.js';

const TARGETS = ['aws/eks', 'aws/ec2', 'local/docker', 'local/minikube'];

describe.each(TARGETS)('Loki limits on %s', (target) => {
  const limits = (parse(read(`deploy/${target}/config/loki/loki-config.yml`)) as { limits_config: Record<string, unknown> }).limits_config;

  it('sizes tenant and per-stream ingestion for whole JSON records', () => {
    expect(limits).toMatchObject({
      ingestion_rate_mb: 40,
      ingestion_burst_size_mb: 80,
      per_stream_rate_limit: '12MB',
      per_stream_rate_limit_burst: '48MB',
    });
  });

  it('truncates an oversized line instead of dropping it', () => {
    expect(limits).toMatchObject({ max_line_size: '256KB', max_line_size_truncate: true });
  });
});
