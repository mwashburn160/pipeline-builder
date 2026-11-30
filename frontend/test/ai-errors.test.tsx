// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * How an AI failure reads to the user (`formatAIError`), and the "answered by"
 * footer (`AIServedBy`) shown under generation results and Ask answers.
 */

import { describe, it, expect } from '@jest/globals';
import { render, screen } from '@testing-library/react';
import { ApiError, QuotaExceededError } from '../src/lib/api/errors';
import { AI_DISABLED_MESSAGE, formatAIError, isAIDisabledError, streamEventError } from '../src/lib/ai-errors';
import { AIDisabledNotice, AIServedBy } from '../src/components/ui/AIServedBy';

const withRetry = (status: number, message: string, retryAfter?: number) => {
  const e = new ApiError(message, status, status === 429 ? 'RATE_LIMIT_EXCEEDED' : 'SERVICE_UNAVAILABLE');
  if (retryAfter !== undefined) e.retryAfter = retryAfter;
  return e;
};

describe('formatAIError', () => {
  it('says AI is turned off for an AI_DISABLED refusal', () => {
    const err = new ApiError('AI features are turned off', 403, 'AI_DISABLED');
    expect(isAIDisabledError(err)).toBe(true);
    expect(formatAIError(err, 'x')).toBe(AI_DISABLED_MESSAGE);
  });

  it('shows the server\'s sentence for an unusable model answer (AI_OUTPUT_INVALID), with our own when it sent none', () => {
    const named = new ApiError("The answer from the AI model (qwen2.5:7b) didn't match the pipeline format. Choose a larger or more capable model and try again.", 502, 'AI_OUTPUT_INVALID');
    expect(formatAIError(named, 'Failed to generate pipeline from URL')).toBe(named.message);
    const bare = new ApiError('', 502, 'AI_OUTPUT_INVALID');
    expect(formatAIError(bare, 'Failed to generate pipeline from URL')).toMatch(/not a usable result.*larger or more capable model/);
  });

  it('tells the user how long a busy provider asked them to wait', () => {
    expect(formatAIError(withRetry(429, 'The AI provider is rate limiting requests. Try again shortly.', 12), 'x'))
      .toBe('The AI provider is rate limiting requests. Retry in 12 s.');
    expect(formatAIError(withRetry(503, 'The AI provider is temporarily unavailable. Try again shortly.', 30), 'x'))
      .toBe('The AI provider is temporarily unavailable. Retry in 30 s.');
  });

  it('still says to retry when the provider sent no Retry-After', () => {
    expect(formatAIError(withRetry(503, 'The AI provider is temporarily unavailable. Try again shortly.'), 'x'))
      .toBe('The AI provider is temporarily unavailable. Try again in a moment.');
  });

  it('leaves a quota refusal to the global notice — its own sentence, untouched', () => {
    const quota = new QuotaExceededError('AI call quota reached (10/10); resets 2026-11-05.', {});
    expect(formatAIError(quota, 'x')).toBe('AI call quota reached (10/10); resets 2026-11-05.');
  });

  it('falls back to the server message, then the fallback', () => {
    expect(formatAIError(new ApiError('The AI provider did not respond in time.', 504), 'x')).toBe('The AI provider did not respond in time.');
    expect(formatAIError(undefined, 'Generation failed')).toBe('Generation failed');
  });
});

describe('streamEventError', () => {
  it('turns an SSE error frame into the same error an HTTP failure would be', () => {
    const err = streamEventError({ type: 'error', message: 'The AI provider is rate limiting requests. Try again shortly.', code: 'RATE_LIMIT_EXCEEDED', status: 429, retryAfterSeconds: 7 });
    expect(err).toBeInstanceOf(ApiError);
    expect(formatAIError(err, 'x')).toBe('The AI provider is rate limiting requests. Retry in 7 s.');
    expect(formatAIError(streamEventError({ type: 'error', message: 'off', code: 'AI_DISABLED', status: 403 }), 'x')).toBe(AI_DISABLED_MESSAGE);
  });
});

describe('AIServedBy', () => {
  it('names the model and provider that ANSWERED, any failover, and the token cost', () => {
    render(<AIServedBy
      servedBy={{ provider: 'anthropic', model: 'claude-sonnet-5-5', fallbackFrom: 'openai' }}
      usage={{ inputTokens: 1200, outputTokens: 300, cachedInputTokens: 1000 }}
    />);
    const line = screen.getByTestId('ai-served-by').textContent ?? '';
    expect(line).toContain('Claude Sonnet 5.5 (Anthropic)');
    expect(line).toContain('OpenAI was unavailable, so it failed over');
    expect(line).toContain('1,500 tokens (1,000 cached)');
  });

  it('adds the Ask turn\'s tool-generation tokens to the total and names the AI calls charged', () => {
    render(<AIServedBy
      servedBy={{ provider: 'anthropic', model: 'claude-sonnet-5-5' }}
      usage={{ inputTokens: 100, outputTokens: 50, cachedInputTokens: 10 }}
      toolUsage={{ inputTokens: 300, outputTokens: 50, cachedInputTokens: 5 }}
      aiCalls={3}
    />);
    const line = screen.getByTestId('ai-served-by').textContent ?? '';
    expect(line).toContain('500 tokens (15 cached)');
    expect(line).toContain('3 AI calls');
  });

  it('says one AI call in the singular, and a waived turn as none charged', () => {
    const { rerender } = render(<AIServedBy servedBy={{ provider: 'anthropic', model: 'x' }} aiCalls={1} />);
    expect(screen.getByTestId('ai-served-by').textContent).toContain('1 AI call');
    expect(screen.getByTestId('ai-served-by').textContent).not.toContain('tokens');
    rerender(<AIServedBy servedBy={{ provider: 'anthropic', model: 'x' }} toolUsage={{ inputTokens: 2, outputTokens: 1 }} aiCalls={0} />);
    expect(screen.getByTestId('ai-served-by').textContent).toContain('3 tokens');
    expect(screen.getByTestId('ai-served-by').textContent).toContain('no AI calls charged');
  });

  it('renders nothing when the response carried no servedBy', () => {
    const { container } = render(<AIServedBy servedBy={undefined} usage={{ inputTokens: 1, outputTokens: 1 }} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('the disabled notice says AI is off and who can turn it back on', () => {
    render(<AIDisabledNotice />);
    expect(screen.getByTestId('ai-disabled-notice')).toHaveTextContent(/turned off for this organization/i);
    expect(screen.getByTestId('ai-disabled-notice')).toHaveTextContent(/administrator/i);
  });
});
