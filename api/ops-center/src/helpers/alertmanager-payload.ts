// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The alert list of an Alertmanager webhook body, normalized for the
 * Alertmanager-driven mutation endpoints (pvc-autoexpand, node-disk-autoexpand,
 * postgres-rung).
 *
 * The body is authenticated but not shape-checked by Alertmanager's contract,
 * and a throw while reading it is a 500 — which Alertmanager answers by
 * re-sending the whole group on every retry. So a malformed entry (null, a
 * scalar, labels that are not an object, a non-string label value) is reduced
 * to an alert with no usable labels, which every caller then counts as ignored.
 */

export interface WebhookAlert {
  status?: string;
  /** String-valued labels only; anything else is dropped. */
  labels: Record<string, string>;
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** The body's alerts, normalized; null when the body has no `alerts` array (a 400). */
export function webhookAlerts(body: unknown): WebhookAlert[] | null {
  if (!isPlainObject(body) || !Array.isArray(body.alerts)) return null;
  return body.alerts.map((raw: unknown) => {
    if (!isPlainObject(raw)) return { labels: {} };
    const labels = isPlainObject(raw.labels)
      ? Object.fromEntries(Object.entries(raw.labels).filter((e): e is [string, string] => typeof e[1] === 'string'))
      : {};
    return { ...(typeof raw.status === 'string' ? { status: raw.status } : {}), labels };
  });
}
