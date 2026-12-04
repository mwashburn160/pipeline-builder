// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The ops-team Slack receivers send resolved notifications (`send_resolved:
 * true`), and a resolved notification carries the same summary and detail as
 * the firing one. Without an explicit marker a recovery reads as a fresh
 * incident: on 2026-12-04 three alerts that had already cleared were posted as
 * "[WARN] <name>" and investigated as new failures. Every Slack receiver that
 * sends resolved notifications must therefore say RESOLVED in its title (the
 * group status) AND per alert (a firing group can list one that just resolved).
 *
 * alertmanager.yml is asserted byte-identical across targets elsewhere
 * (bringup-contract), so checking the eks copy covers them all; every target is
 * checked anyway so a failure names the file.
 */

import { describe, expect, it } from '@jest/globals';
import { ALL_TARGETS, yamlDocs } from '../src/index.js';

type SlackConfig = { send_resolved?: boolean; title?: string; text?: string };
type AlertmanagerConfig = { receivers?: { name: string; slack_configs?: SlackConfig[] }[] };

const TITLE_MARKER = '{{ if eq .Status "resolved" }}[RESOLVED] {{ end }}';
const ALERT_MARKER = '{{ if eq .Status "resolved" }}*RESOLVED* {{ end }}';

describe('Slack alert notifications mark resolved alerts', () => {
  for (const target of ALL_TARGETS) {
    const file = `${target}/config/alertmanager/alertmanager.yml`;
    const [config] = yamlDocs<AlertmanagerConfig>(file);
    const slack = (config?.receivers ?? []).flatMap((r) =>
      (r.slack_configs ?? []).filter((c) => c.send_resolved).map((c) => ({ receiver: r.name, ...c })));

    it(`${file} has resolved-sending Slack receivers to check`, () => {
      expect(slack.map((c) => c.receiver).sort()).toEqual(['critical-slack', 'warning-slack']);
    });

    for (const c of slack) {
      it(`${file} ${c.receiver}: title starts with the RESOLVED marker`, () => {
        expect(c.title?.startsWith(TITLE_MARKER)).toBe(true);
      });

      it(`${file} ${c.receiver}: every alert line is marked when resolved`, () => {
        // The marker must sit inside the per-alert range, before the summary.
        const body = c.text ?? '';
        const range = body.indexOf('{{ range .Alerts }}');
        const marker = body.indexOf(`${ALERT_MARKER}*Summary:*`);
        expect([range >= 0, marker > range]).toEqual([true, true]);
      });
    }
  }
});
