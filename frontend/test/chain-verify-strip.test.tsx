// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * A verification started for one org must never paint its verdict next to
 * another. The strip reset its result when the org in scope changed, but a
 * request still in flight landed afterwards and showed org A's "Chain intact"
 * beside org B.
 */

import { it, expect, jest } from '@jest/globals';
import { at } from './helpers/at';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen, fireEvent, act } from '@testing-library/react';

const verifyAuditChain = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({ __esModule: true, default: { verifyAuditChain: (...a: unknown[]) => verifyAuditChain(...a) } }));

import { ChainVerifyStrip } from '../src/components/audit/ChainVerifyStrip';

it('drops a result that arrives after the org in scope changed', async () => {
  let resolveA: (v: unknown) => void = () => undefined;
  verifyAuditChain.mockReturnValueOnce(new Promise((r) => { resolveA = r; }));
  const { rerender } = render(<ChainVerifyStrip orgId="org-a" renderOrgRef={(id) => id} />);
  fireEvent.click(screen.getByRole('button', { name: /verify integrity/i }));
  const signal = (at(verifyAuditChain.mock.calls, 0)[1] as { signal: AbortSignal }).signal;

  rerender(<ChainVerifyStrip orgId="org-b" renderOrgRef={(id) => id} />);
  expect(signal.aborted).toBe(true);
  await act(async () => { resolveA({ success: true, data: { ok: true, count: 3 } }); });

  expect(screen.queryByText(/chain intact/i)).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: /verify integrity/i })).not.toBeDisabled();
});

it('does not claim an unqualified "Chain intact" when rows could not be verified', async () => {
  // The server reports `unverifiable` — rows whose digest could not be computed
  // at WRITE time, which it is explicit is NOT tampering. The frontend type used
  // to omit the field, so those events sat outside the proof while the badge read
  // a flat "Chain intact (N events)". Green is right (no tamper); silent is not.
  verifyAuditChain.mockResolvedValueOnce({ success: true, data: { ok: true, count: 1000, unverifiable: 12 } });
  render(<ChainVerifyStrip orgId="org-a" renderOrgRef={(id) => id} />);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /verify integrity/i })); });

  expect(screen.getByText(/1000 events, 12 could not be verified/)).toBeInTheDocument();
  expect(screen.queryByText(/TAMPER DETECTED/)).not.toBeInTheDocument();
});

it('reports a clean chain plainly when every row verified', async () => {
  verifyAuditChain.mockResolvedValueOnce({ success: true, data: { ok: true, count: 7, unverifiable: 0 } });
  render(<ChainVerifyStrip orgId="org-a" renderOrgRef={(id) => id} />);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /verify integrity/i })); });

  expect(screen.getByText(/Chain intact \(7 events\)/)).toBeInTheDocument();
  expect(screen.queryByText(/could not be verified/)).not.toBeInTheDocument();
});

it('names a truncated tail (no surviving row to point at) instead of "broken at unknown"', async () => {
  verifyAuditChain.mockResolvedValueOnce({ success: true, data: { ok: false, reason: 'tail-truncated', count: 2, lastSeq: 2 } });
  render(<ChainVerifyStrip orgId="org-a" renderOrgRef={(id) => id} />);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /verify integrity/i })); });

  expect(screen.getByText(/TAMPER DETECTED — the newest events were deleted/)).toBeInTheDocument();
  expect(screen.queryByText(/unknown/)).not.toBeInTheDocument();
});

it('names the offending event for a row-level break', async () => {
  verifyAuditChain.mockResolvedValueOnce({ success: true, data: { ok: false, reason: 'hash-mismatch', brokenAt: 'evt-9', count: 4 } });
  render(<ChainVerifyStrip orgId="org-a" renderOrgRef={(id) => id} />);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /verify integrity/i })); });

  expect(screen.getByText(/an event was altered \(at evt-9\)/)).toBeInTheDocument();
});

it.each([
  ['head-truncated', /TAMPER DETECTED — the oldest events were deleted outside the retention window/],
  ['watermark-invalid', /TAMPER DETECTED — a retention watermark failed its signature check or belongs to another chain/],
])('names a %s break in plain words', async (reason, text) => {
  verifyAuditChain.mockResolvedValueOnce({ success: true, data: { ok: false, reason, count: 5 } });
  render(<ChainVerifyStrip orgId="org-a" renderOrgRef={(id) => id} />);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /verify integrity/i })); });

  expect(screen.getByText(text)).toBeInTheDocument();
});

it('announces the verdict in a live region (a tamper alert must not be silent)', async () => {
  verifyAuditChain.mockResolvedValueOnce({ success: true, data: { ok: false, count: 3, unverifiable: 0, reason: 'hash-mismatch', brokenAt: 'ev-2' } });
  render(<ChainVerifyStrip orgId="org-a" renderOrgRef={(id) => id} />);
  const status = screen.getByRole('status');
  expect(status).toBeEmptyDOMElement();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /verify integrity/i })); });
  expect(status).toHaveTextContent(/tamper detected/i);
});
