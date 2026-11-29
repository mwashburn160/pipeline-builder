// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The commit half of propose/confirm, below the panel:
 *  - an edit whose live re-read comes back empty is refused, not sent with the
 *    client-side staleness check silently skipped;
 *  - a template draft without `props` is not offered an enabled Create (the
 *    commit would only refuse it as incomplete);
 *  - a double click on Apply commits ONCE — two creates would be two pipelines.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { act, renderHook } from '@testing-library/react';
import type { AnyFn } from './helpers/mock-fn';
import type { ChatMessage } from '../src/components/ask/ask-chat';
import type { Proposal } from '../src/components/ask/proposal';
import { proposalReady } from '../src/components/ask/proposal';
import { commitProposal } from '../src/components/ask/proposal-commit';
import { useProposalActions } from '../src/components/ask/useProposalActions';

const getPipelineById = jest.fn<AnyFn>();
const updatePipeline = jest.fn<AnyFn>();
const createPipeline = jest.fn<AnyFn>();

jest.mock('@/lib/api-cache', () => ({
  __esModule: true,
  invalidate: { pipelines: jest.fn(), plugins: jest.fn(), organizations: jest.fn(), templates: jest.fn() },
}));
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    getPipelineById: (...a: unknown[]) => getPipelineById(...a),
    updatePipeline: (...a: unknown[]) => updatePipeline(...a),
    createPipeline: (...a: unknown[]) => createPipeline(...a),
  },
}));

const EDIT: Proposal = {
  kind: 'pipeline-edit',
  id: 'p1',
  current: { pipelineName: 'web-ci' },
  proposed: { pipelineName: 'web-ci-v2' },
  changedFields: ['pipelineName'],
};

beforeEach(() => {
  jest.clearAllMocks();
});

describe('commitProposal', () => {
  it('refuses an edit whose live entity could not be read, and writes nothing', async () => {
    getPipelineById.mockResolvedValue({ success: true, data: {} });
    await expect(commitProposal(EDIT)).rejects.toThrow(/no longer exists/i);
    expect(updatePipeline).not.toHaveBeenCalled();
  });

  it('refuses an edit with no id before reading anything', async () => {
    await expect(commitProposal({ ...EDIT, id: undefined })).rejects.toThrow(/incomplete/i);
    expect(getPipelineById).not.toHaveBeenCalled();
    expect(updatePipeline).not.toHaveBeenCalled();
  });
});

describe('proposalReady', () => {
  it('a template draft without props is not ready (its commit needs both)', () => {
    expect(proposalReady({ kind: 'template', template: { name: 'node' } })).toBe(false);
    expect(proposalReady({ kind: 'template', template: { name: 'node', props: {} } })).toBe(true);
  });
});

describe('useProposalActions', () => {
  it('a double click commits once', async () => {
    let resolve!: (v: unknown) => void;
    createPipeline.mockReturnValue(new Promise((r) => { resolve = r; }));
    const messages: ChatMessage[] = [{ role: 'assistant', content: '', proposal: { kind: 'pipeline', props: { project: 'web' } } }];
    const setMessages = jest.fn();
    const { result } = renderHook(() => useProposalActions({
      messages,
      setMessages,
      can: () => true,
      isReadOnly: false,
      draftOutcome: { accepted: jest.fn(), discarded: jest.fn() } as never,
      pendingDraftIndex: { current: null },
    }));
    let first!: Promise<void>;
    let second!: Promise<void>;
    act(() => {
      first = result.current.commitProposal(0);
      second = result.current.commitProposal(0);
    });
    await act(async () => { resolve({ success: true }); await first; await second; });
    expect(createPipeline).toHaveBeenCalledTimes(1);
  });
});
