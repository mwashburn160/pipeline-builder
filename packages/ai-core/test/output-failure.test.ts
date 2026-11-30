// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `outputFailure` — a model that ANSWERED, but not with a usable structured
 * result. Before it, the SDK's NoObjectGeneratedError / NoOutputGeneratedError
 * fell through every branch of the AI error classifier and the user saw the bare
 * "Failed to generate pipeline from URL", with nothing to act on. A small local
 * model (Qwen 2.5 7B) hits all three cases: cut off at the output cap, prose or
 * broken JSON, and JSON of the wrong shape.
 */

import { describe, it, expect } from '@jest/globals';
import { AIOutputInvalidError, ErrorCode } from '@pipeline-builder/api-core';
import { JSONParseError, NoObjectGeneratedError, NoOutputGeneratedError, TypeValidationError } from 'ai';
import { outputFailure } from '../src/output-failure.js';

const SERVED = { provider: 'openai-compatible', model: 'qwen2.5-7b-instruct', format: 'pipeline' };
// Repo content the model echoed: it must never reach the message or the log fields.
const SECRET_TEXT = '{"project":"acme-internal-secret","synth":';
const usage = { inputTokens: 100, outputTokens: 4096, totalTokens: 4196 } as never;
const response = { id: 'r', timestamp: new Date(0), modelId: 'qwen2.5-7b-instruct' };

function noObject(cause: Error, finishReason: string, text = SECRET_TEXT, message = 'No object generated: could not parse the response.') {
  return new NoObjectGeneratedError({ message, cause, text, response, usage, finishReason: finishReason as never });
}

function assertNoLeak(error: AIOutputInvalidError) {
  const everything = JSON.stringify({ message: error.message, details: error.details, diagnostics: error.diagnostics });
  expect(everything).not.toContain('acme-internal-secret');
}

describe('outputFailure', () => {
  it('says the answer was cut off when the model stopped at the output limit', () => {
    const cause = new JSONParseError({ text: SECRET_TEXT, cause: new SyntaxError('Unexpected end of JSON input') });
    const error = outputFailure(noObject(cause, 'length'), SERVED)!;

    expect(error).toBeInstanceOf(AIOutputInvalidError);
    expect(error.statusCode).toBe(502);
    expect(error.code).toBe(ErrorCode.AI_OUTPUT_INVALID);
    expect(error.reason).toBe('truncated');
    expect(error.message).toMatch(/cut off/i);
    expect(error.message).toMatch(/output limit/i);
    expect(error.diagnostics).toEqual(expect.objectContaining({
      provider: 'openai-compatible', model: 'qwen2.5-7b-instruct', finishReason: 'length', outputLength: SECRET_TEXT.length,
    }));
    assertNoLeak(error);
  });

  it('says the answer was not valid JSON, names the model and suggests a more capable one', () => {
    const cause = new JSONParseError({ text: 'Sure! Here is your pipeline:', cause: new SyntaxError('Unexpected token S') });
    const error = outputFailure(noObject(cause, 'stop', 'Sure! Here is your pipeline:'), SERVED)!;

    expect(error.reason).toBe('invalid-json');
    expect(error.message).toMatch(/not valid JSON/);
    expect(error.message).toContain('qwen2.5-7b-instruct');
    expect(error.message).toMatch(/larger or more capable model/);
    expect(error.diagnostics).toEqual(expect.objectContaining({ finishReason: 'stop', outputLength: 28 }));
  });

  it('says the answer did not match the format, and logs issue PATHS and codes only — never values', () => {
    // A ZodError's shape (ai-core does not depend on zod): issue messages and
    // `input` carry the offending VALUES.
    const zodError = Object.assign(new Error('acme-internal-secret'), {
      issues: [
        { code: 'invalid_type', path: ['project'], message: 'expected string, received acme-internal-secret', input: 42 },
        { code: 'invalid_value', path: ['synth', 'source', 'type'], message: 'got acme-internal-secret', input: 'acme-internal-secret' },
      ],
    });
    const cause = new TypeValidationError({ value: { project: 'acme-internal-secret' }, cause: zodError });
    const error = outputFailure(noObject(cause, 'stop', SECRET_TEXT, 'No object generated: response did not match schema.'), SERVED)!;

    expect(error.reason).toBe('schema-mismatch');
    expect(error.message).toMatch(/didn't match the pipeline format/);
    expect(error.message).toContain('qwen2.5-7b-instruct');
    expect(error.message).toMatch(/larger or more capable model/);
    expect(error.diagnostics.issues).toEqual([
      { path: 'project', code: 'invalid_type' },
      { path: 'synth.source.type', code: 'invalid_value' },
    ]);
    assertNoLeak(error);
  });

  it('reads standard-schema issues (an array) as well as a ZodError', () => {
    const cause = new TypeValidationError({ value: {}, cause: [{ path: ['stages', 0, { key: 'steps' }], code: 'invalid_type', message: 'x' }] });
    const error = outputFailure(noObject(cause, 'stop'), SERVED)!;
    expect(error.diagnostics.issues).toEqual([{ path: 'stages.0.steps', code: 'invalid_type' }]);
  });

  it('logs no issues for a validation error it cannot read, and an empty path for a root issue', () => {
    const opaque = outputFailure(noObject(new TypeValidationError({ value: {}, cause: new Error('x') }), 'stop'), SERVED)!;
    expect(opaque.diagnostics.issues).toEqual([]);
    const root = outputFailure(noObject(new TypeValidationError({ value: {}, cause: [{ code: 'invalid_type', message: 'x' }] }), 'stop'), SERVED)!;
    expect(root.diagnostics.issues).toEqual([{ path: '', code: 'invalid_type' }]);
  });

  it('counts the answer too: a prompt plus an answer that overran the window is an overflow', () => {
    const cause = new JSONParseError({ text: '{', cause: new SyntaxError('x') });
    const overran = new NoObjectGeneratedError({
      message: 'x', cause, response, usage: { inputTokens: 6000, outputTokens: 2192, totalTokens: 8192 } as never, finishReason: 'length' as never,
    });
    expect(outputFailure(overran, { ...SERVED, contextWindow: 8192 })!.reason).toBe('context-overflow');
    // No usage reported: it cannot be called an overflow, and no text means an output length of 0.
    const unknown = new NoObjectGeneratedError({ message: 'x', cause, response, usage: {} as never, finishReason: 'stop' as never });
    const failure = outputFailure(unknown, { ...SERVED, contextWindow: 8192 })!;
    expect(failure.reason).toBe('invalid-json');
    expect(failure.diagnostics.outputLength).toBe(0);
  });

  it('says the model returned nothing for a NoOutputGeneratedError', () => {
    const error = outputFailure(new NoOutputGeneratedError({ message: 'No output generated. Check the stream for errors.' }), SERVED)!;
    expect(error.reason).toBe('no-output');
    expect(error.message).toMatch(/returned no answer/);
    expect(error.message).toContain('qwen2.5-7b-instruct');
    expect(outputFailure(new NoOutputGeneratedError(), { format: 'pipeline' })!.message).toMatch(/^The AI model returned no answer/);
  });

  it('blames the context window, not the model, when the prompt filled it', () => {
    // Ollama keeps the prompt's TAIL when it overflows num_ctx: the system prompt
    // and its rules are what get dropped, so the model cannot produce the format.
    const cause = new TypeValidationError({ value: {}, cause: [{ path: ['synth'], code: 'invalid_type', message: 'x' }] });
    const full = new NoObjectGeneratedError({
      message: 'No object generated: response did not match schema.',
      cause,
      text: '{}',
      response,
      usage: { inputTokens: 8150, outputTokens: 40, totalTokens: 8190 } as never,
      finishReason: 'stop' as never,
    });
    const error = outputFailure(full, { ...SERVED, contextWindow: 8192 })!;
    expect(error.reason).toBe('context-overflow');
    expect(error.message).toMatch(/context window \(8192 tokens\)/);
    expect(error.message).toMatch(/OLLAMA_NUM_CTX/);
    expect(error.diagnostics).toEqual(expect.objectContaining({ inputTokens: 8150, contextWindow: 8192 }));

    // Well inside the window it stays a format problem.
    const roomy = new NoObjectGeneratedError({
      message: 'No object generated: response did not match schema.',
      cause,
      text: '{}',
      response,
      usage: { inputTokens: 5000, outputTokens: 40, totalTokens: 5040 } as never,
      finishReason: 'stop' as never,
    });
    expect(outputFailure(roomy, { ...SERVED, contextWindow: 8192 })!.reason).toBe('schema-mismatch');
  });

  it('works without a model name', () => {
    const cause = new JSONParseError({ text: 'x', cause: new SyntaxError('x') });
    const error = outputFailure(noObject(cause, 'stop', 'x'), { format: 'plugin' })!;
    expect(error.message).toMatch(/^The AI model's answer was not valid JSON/);
    const overflow = outputFailure(noObject(cause, 'stop', 'x'), { format: 'plugin', contextWindow: 100 })!;
    expect(overflow.message).toMatch(/context window \(100 tokens\) of the AI model,/);
  });

  it('leaves every other error alone', () => {
    expect(outputFailure(new Error('socket hang up'), SERVED)).toBeUndefined();
    expect(outputFailure(Object.assign(new Error('x'), { statusCode: 429 }), SERVED)).toBeUndefined();
    expect(outputFailure(undefined, SERVED)).toBeUndefined();
  });
});
