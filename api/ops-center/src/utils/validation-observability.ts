// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Request schemas for the observability surface: alert destinations, alert
 * rules and dashboards. Split out of `utils/validation.ts` so the size caps
 * these schemas read from `config.observability` are declared next to the only
 * three controllers that use them.
 */

import { VISIBILITIES } from '@pipeline-builder/api-core';
import { ALERT_CHANNELS, ALERT_RULE_SEVERITIES } from '@pipeline-builder/api-core/wire-vocabulary';
import { z } from 'zod';
import { config } from '../config/index.js';
import { REQUEST_LIMITS } from '../config/request-limits.js';

// Observability: alert destinations and dashboards

const {
  alertDestinationMaxLabel,
  dashboardMaxName,
  dashboardMaxDescription,
  dashboardMaxPanelTitle,
  dashboardMaxPanels,
} = config.observability;

const alertChannelSchema = z.enum(ALERT_CHANNELS, { message: `must be one of: ${ALERT_CHANNELS.join(', ')}` });
const alertSeveritySchema = z.enum(ALERT_RULE_SEVERITIES, { message: `must be one of: ${ALERT_RULE_SEVERITIES.join(', ')}` });
/** `enabled` is honoured only when it is a real boolean; anything else leaves it unset. */
const optionalBoolean = z.unknown().optional().transform((v) => (typeof v === 'boolean' ? v : undefined));

/** POST /observability/alert-destinations. The target's per-channel rules and
 *  the webhook SSRF check need the channel (and, on update, the stored row), so
 *  the controller applies them after this shape check. */
export const createAlertDestinationSchema = z.object({
  channel: alertChannelSchema,
  label: z.string().min(1, 'is required').max(alertDestinationMaxLabel),
  target: z.unknown().optional().transform((v) => (typeof v === 'string' ? v : '')),
  minSeverity: alertSeveritySchema.optional(),
  enabled: optionalBoolean,
});

/** PUT /observability/alert-destinations/:id — every field optional; an empty
 *  target means "keep the stored one". */
export const updateAlertDestinationSchema = z.object({
  channel: alertChannelSchema.optional(),
  label: z.string().min(1).max(alertDestinationMaxLabel).optional(),
  target: z.string().optional(),
  minSeverity: alertSeveritySchema.optional(),
  enabled: optionalBoolean,
});

/** One grid coordinate (react-grid-layout cells): a whole, non-negative number. */
const layoutCoord = z.number().int().min(0).max(10_000);
/** Layout entries a dashboard may carry — the panel cap with room for keys the
 *  editor has not pruned yet. */
const LAYOUT_MAX_ENTRIES = dashboardMaxPanels * 4;
/** `{ [panelKey]: {x, y, w, h, minW?, minH?} }` — stored verbatim and fed to
 *  every viewer's grid, so nothing beyond the coordinates is accepted. */
const dashboardLayoutSchema = z.record(
  z.string().min(1).max(64),
  z.object({
    x: layoutCoord,
    y: layoutCoord,
    w: layoutCoord,
    h: layoutCoord,
    minW: layoutCoord.optional(),
    minH: layoutCoord.optional(),
  }).strict(),
).refine((l) => Object.keys(l).length <= LAYOUT_MAX_ENTRIES, `may hold at most ${LAYOUT_MAX_ENTRIES} entries`);

/** One panel's SHAPE. Whether its catalog key exists and is available to the
 *  caller is decided in the controller (it depends on who is asking). */
const dashboardPanelSchema = z.object({
  queryKey: z.string().min(1).max(100),
  title: z.string().min(1).max(dashboardMaxPanelTitle),
  vizKind: z.string().min(1).max(30).optional(),
  span: z.number().min(1).max(12).optional(),
  groupBy: z.unknown().optional().transform((v) => (typeof v === 'string' ? v : null)),
  format: z.unknown().optional().transform((v) => (typeof v === 'string' ? v : null)),
  position: z.unknown().optional().transform((v) => (typeof v === 'number' ? v : undefined)),
});

const dashboardFields = {
  description: z.string().min(1).max(dashboardMaxDescription).nullish(),
  visibility: z.enum(VISIBILITIES, { message: `must be one of: ${VISIBILITIES.join(', ')}` }).optional(),
  /** Grid positions by panel; a non-object is ignored rather than refused, a
   *  malformed object is refused. */
  layoutJson: z.preprocess(
    (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : undefined),
    dashboardLayoutSchema.optional(),
  ),
  panels: z.array(dashboardPanelSchema).max(dashboardMaxPanels, `exceeds the ${dashboardMaxPanels}-panel cap`).optional(),
};

/** POST /dashboards. */
export const createDashboardSchema = z.object({
  name: z.string().min(1, 'is required').max(dashboardMaxName),
  ...dashboardFields,
});

/** PUT /dashboards/:id — a partial update; `panels`, when present, replaces the set. */
export const updateDashboardSchema = z.object({
  name: z.string().min(1).max(dashboardMaxName).optional(),
  ...dashboardFields,
});

// Alert rules

/** Longest alert-rule expression accepted (see config/request-limits.ts). */
const ALERT_RULE_EXPR_MAX = REQUEST_LIMITS.alertRuleExprMaxChars;
const alertRuleExpr = z.string({ message: 'is required' }).max(ALERT_RULE_EXPR_MAX, `must be <= ${ALERT_RULE_EXPR_MAX} chars`);

const alertRuleFields = {
  forDuration: z.string().max(32).optional(),
  severity: alertSeveritySchema.optional(),
  description: z.string().optional(),
  enabled: z.boolean().optional(),
};

/** POST /observability/alert-rules. The PromQL itself is checked (and scoped
 *  to the org) by the alert-rule service after this shape check. */
export const createAlertRuleSchema = z.object({
  name: z.string({ message: 'is required' }),
  expr: alertRuleExpr,
  summary: z.string({ message: 'is required' }),
  ...alertRuleFields,
});

/** PUT /observability/alert-rules/:id — any subset of the same fields. */
export const updateAlertRuleSchema = z.object({
  name: z.string().optional(),
  expr: alertRuleExpr.optional(),
  summary: z.string().optional(),
  ...alertRuleFields,
});
