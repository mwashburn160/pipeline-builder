// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The AI provider + model catalog, as DATA ONLY.
 *
 * Dependency-free and env-free so the browser imports it directly
 * (`@pipeline-builder/api-core/ai-catalog`) — the frontend's model picker and the
 * backend's provider registry read the one list, instead of the frontend keeping a
 * hand-maintained mirror that drifted every time a model shipped. Anything that
 * reads the environment (the OpenAI-compatible endpoint, provider key env vars)
 * stays in `constants/ai-providers.ts`, which re-exports this.
 */

/** Metadata for a single AI model. */
export interface AIModelInfo {
  /** Model identifier used in API calls (e.g. "claude-sonnet-5-5"). */
  id: string;
  /** Human-readable display name (e.g. "Claude Sonnet 5.5"). */
  name: string;
}

/** Metadata for an AI provider with its available models. */
export interface AIProviderInfo {
  /** Provider identifier (e.g. "anthropic", "openai", "google"). */
  id: string;
  /** Human-readable display name (e.g. "Anthropic"). */
  name: string;
  /** Models available for this provider. */
  models: AIModelInfo[];
  /**
   * The provider authenticates with the DEPLOYMENT's own credentials (an IAM
   * role), not an API key — so there is no key for an organization to bring.
   * Absent = key-based.
   *
   * This is the ONE place that fact is recorded. Everything that asks "can an
   * org hold its own key for this provider?" reads {@link AI_KEY_PROVIDER_IDS}
   * or {@link isKeylessProviderId}: the settings picker that offers the slot,
   * the platform that stores and re-encrypts it, the internal route that serves
   * it, and the model selection that spends it. They disagreed once — the
   * picker offered Amazon Bedrock, the platform encrypted the key and reported
   * it `configured`, and no AI call could ever use it.
   */
  keyless?: true;
}

/**
 * Standard AI provider catalog — single source of truth for all supported
 * providers and their models. The FIRST model of a provider is its default
 * (what a provider-only request resolves to), so order matters.
 */
export const AI_PROVIDER_CATALOG: Record<string, AIProviderInfo> = {
  'anthropic': {
    id: 'anthropic',
    name: 'Anthropic',
    models: [
      { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5' },
      { id: 'claude-opus-5-5', name: 'Claude Opus 5.5' },
      { id: 'claude-fable-5-1', name: 'Claude Fable 5.1' },
      { id: 'claude-haiku-4-5-20251001', name: 'Claude Haiku 4.5' },
    ],
  },
  'openai': {
    id: 'openai',
    name: 'OpenAI',
    models: [
      { id: 'gpt-5.6-sol', name: 'GPT-5.6 Sol' },
      { id: 'gpt-5.6-terra', name: 'GPT-5.6 Terra' },
      { id: 'gpt-5.6-luna', name: 'GPT-5.6 Luna' },
    ],
  },
  'google': {
    id: 'google',
    name: 'Google',
    models: [
      { id: 'gemini-3.7-flash', name: 'Gemini 3.7 Flash' },
      { id: 'gemini-3.1-pro-preview', name: 'Gemini 3.1 Pro' },
    ],
  },
  'xai': {
    id: 'xai',
    name: 'xAI (Grok)',
    models: [
      { id: 'grok-4.6', name: 'Grok 4.6' },
      { id: 'grok-4.5', name: 'Grok 4.5' },
      { id: 'grok-4.3', name: 'Grok 4.3' },
    ],
  },
  'amazon-bedrock': {
    id: 'amazon-bedrock',
    name: 'Amazon Bedrock',
    // Authenticated by the deployment's IAM role, never an org-supplied key.
    keyless: true,
    // Bedrock ids are region-scoped cross-region inference profiles; the `us.`
    // prefix targets US regions — swap the prefix (eu./apac./…) to match your
    // deploy region, and confirm availability in the Bedrock console.
    models: [
      { id: 'us.anthropic.claude-sonnet-5-5', name: 'Claude Sonnet 5.5' },
      { id: 'us.anthropic.claude-opus-5-5', name: 'Claude Opus 5.5' },
      { id: 'us.anthropic.claude-haiku-4-5-20251001-v1:0', name: 'Claude Haiku 4.5' },
      { id: 'us.amazon.nova-pro-v1:0', name: 'Amazon Nova Pro' },
    ],
  },
};

/**
 * Provider ids an organization CAN hold its own API key for — the catalog minus
 * the keyless providers ({@link AIProviderInfo.keyless}).
 *
 * The single list behind every org-key surface: the settings picker offers these
 * slots, the platform stores and re-encrypts these fields, `GET
 * /internal/ai/keys/:orgId/:provider` serves only these, and org-aware model
 * selection spends only these. A provider absent here has no org key by
 * construction, so no caller needs its own exclusion.
 */
export const AI_KEY_PROVIDER_IDS: readonly string[] = Object.values(AI_PROVIDER_CATALOG)
  .filter((p) => !p.keyless)
  .map((p) => p.id);

/** True when the provider authenticates with the deployment's own credentials rather than a key. */
export function isKeylessProviderId(providerId: string): boolean {
  return AI_PROVIDER_CATALOG[providerId]?.keyless === true;
}

/** Display names by provider id — the catalog's names, for UI surfaces that list providers. */
export const AI_PROVIDER_NAMES: Record<string, string> = Object.fromEntries(
  Object.values(AI_PROVIDER_CATALOG).map((p) => [p.id, p.name]),
);

/** Model lists by provider id — the catalog's models, for UI surfaces that need only those. */
export const AI_PROVIDER_MODELS: Record<string, AIModelInfo[]> = Object.fromEntries(
  Object.values(AI_PROVIDER_CATALOG).map((p) => [p.id, p.models]),
);

// ---------------------------------------------------------------------------
// AI drafts and the AI usage report — browser-safe, so the frontend's draft
// reporting and usage panel read these catalogs instead of mirroring them.
// Shared by the generators and the Ask agent (which issue a draft id per draft,
// naming its feature), ask-agent's `POST /ask-agent/draft-outcome` (which
// validates a reported outcome against both catalogs) and the quota service
// (which validates the forwarded count again and reports it).
// ---------------------------------------------------------------------------

/**
 * What happened to one AI-generated draft:
 *  - `accepted`        — created / applied exactly as drafted;
 *  - `edited_accepted` — the user changed it, then created / applied it;
 *  - `discarded`       — closed, dismissed or replaced without being used.
 */
export const AI_DRAFT_OUTCOMES = ['accepted', 'edited_accepted', 'discarded'] as const;
export type AiDraftOutcome = (typeof AI_DRAFT_OUTCOMES)[number];

/**
 * The AI features that produce a draft a user accepts or discards — the subset
 * of the AI usage ledger's `feature` values (api-server `AiFeature`) a draft
 * outcome may name. `ask` answers questions and `report-summary` writes into a
 * report: neither offers a draft to accept.
 */
export const AI_DRAFT_FEATURES = ['agent', 'pipeline-generate', 'plugin-generate'] as const;
export type AiDraftFeature = (typeof AI_DRAFT_FEATURES)[number];

/**
 * Lifetime of a draft id (1 h): long enough for a user to review and edit a
 * draft before creating it, short enough that a harvested id is soon worthless.
 */
export const AI_DRAFT_ID_TTL_MS = 60 * 60 * 1000;

/** Shape of a draft id: 24 random bytes, base64url (32 characters). */
export const AI_DRAFT_ID_PATTERN = /^[A-Za-z0-9_-]{32}$/;

/** Time-bucket sizes the AI usage report offers. */
export const AI_USAGE_INTERVALS = ['day', 'week'] as const;
export type AiUsageInterval = (typeof AI_USAGE_INTERVALS)[number];

/**
 * The report's FEATURE dimension, keyed, with its label. Every ledger
 * `feature` folds onto one key ({@link reportFeatureOf}): the agent's per-tool
 * generations (`agent-tool:<name>`) collapse to `agent-tool`, and anything not
 * listed (or unattributed) is `other` — so the dimension stays bounded however
 * many tools the agent grows.
 */
export const AI_REPORT_FEATURES = {
  'ask': 'Ask (how-to answers)',
  'agent': 'Ask agent',
  'agent-tool': 'Ask agent tools',
  'pipeline-generate': 'Pipeline generation',
  'plugin-generate': 'Plugin generation',
  'report-summary': 'Report summary',
  'other': 'Other',
} as const satisfies Record<string, string>;
export type AiReportFeature = keyof typeof AI_REPORT_FEATURES;

/** Fold a raw ledger `feature` onto the report catalog. */
export function reportFeatureOf(raw: string | null | undefined): AiReportFeature {
  if (!raw) return 'other';
  if (raw.startsWith('agent-tool:')) return 'agent-tool';
  return Object.hasOwn(AI_REPORT_FEATURES, raw) ? (raw as AiReportFeature) : 'other';
}

/**
 * Who made the call, at TYPE level only (never which person): a signed-in
 * user's session, an org service account, or the system (an internal service
 * or scheduled work — the ledger's `service` principal, or none).
 */
export const AI_CALLER_TYPES = ['user', 'service_account', 'system'] as const;
export type AiCallerType = (typeof AI_CALLER_TYPES)[number];

/** Labels for {@link AI_CALLER_TYPES} (the CSV and the panel use the same words). */
export const AI_CALLER_TYPE_LABELS: Record<AiCallerType, string> = {
  user: 'User sessions',
  service_account: 'Service accounts',
  system: 'System',
};
