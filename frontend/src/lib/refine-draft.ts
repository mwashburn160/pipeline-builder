// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import api from '@/lib/api';
import type { StreamEvent } from '@/lib/api/client/stream';
import { routesViaAskAgent, splitAskAgentModel } from '@/lib/ai-constants';
import { streamAgentDraft } from '@/lib/ask-agent-draft';
import type { BuilderProps } from '@/types';

/** The AI selection a refinement runs on (the create tabs' `useAIProviders` state). */
interface RefineSelection {
  selectedProvider: string;
  selectedModel: string;
  customApiKey: string;
}

/**
 * The stream that refines `current` by `instruction` — the review's "Refine":
 * `POST /pipelines/generate/stream` with `previousConfig`, so the model edits
 * the draft rather than starting over.
 *
 * A "Local model" selection routed via the Ask agent names the real provider
 * and model inside its composite id; the refinement goes to the same generator
 * the agent's tool delegates to, directly, with that provider and model. When
 * the id names no provider (the agent's own default model), the agent drafts
 * it, given the instruction and the current configuration.
 */
export function refineStream(ai: RefineSelection, instruction: string, current: BuilderProps, signal?: AbortSignal): AsyncGenerator<StreamEvent> {
  const apiKey = ai.customApiKey.trim() || undefined;
  if (!routesViaAskAgent(ai.selectedProvider)) {
    return api.streamPipelineFromPrompt(instruction, ai.selectedProvider, ai.selectedModel, { apiKey, previousConfig: current, signal });
  }
  const { provider, model } = splitAskAgentModel(ai.selectedModel);
  if (provider) return api.streamPipelineFromPrompt(instruction, provider, model, { previousConfig: current, signal });
  return streamAgentDraft('pipeline', `${instruction}\n\nChange this existing pipeline configuration accordingly:\n${JSON.stringify(current)}`, ai.selectedModel, { signal });
}
