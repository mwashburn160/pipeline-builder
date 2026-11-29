// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Discount redemption is a billing write:
 *  - a double click on Apply redeems the code ONCE;
 *  - a preview that lands after the code was edited is dropped — it priced a
 *    code that is no longer the one Apply would send.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { AnyFn } from './helpers/mock-fn';
import type { Subscription } from '../src/types';
import { DiscountRedeem } from '../src/components/billing/DiscountRedeem';

jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule());
const redeemDiscountCode = jest.fn<AnyFn>();
const previewDiscountCode = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => {
  const actual = jest.requireActual<typeof import('../src/lib/api')>('../src/lib/api');
  return {
    __esModule: true,
    ApiError: actual.ApiError,
    default: {
      redeemDiscountCode: (...a: unknown[]) => redeemDiscountCode(...a),
      previewDiscountCode: (...a: unknown[]) => previewDiscountCode(...a),
      removeSubscriptionDiscount: jest.fn<AnyFn>(),
    },
  };
});

const SUB = { id: 's1', currency: 'usd' } as unknown as Subscription;
const BREAKDOWN = { items: [], interval: 'monthly', totalCents: 900, currency: 'usd', creditRemainingCents: 0 };

function deferred() {
  let resolve!: (v: unknown) => void;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}

beforeEach(() => { jest.clearAllMocks(); });

describe('DiscountRedeem', () => {
  it('a double click on Apply redeems once', async () => {
    const d = deferred();
    redeemDiscountCode.mockReturnValue(d.promise);
    const onApplied = jest.fn();
    render(<DiscountRedeem subscription={SUB} canManage onApplied={onApplied} />);
    fireEvent.change(screen.getByLabelText('Discount code'), { target: { value: 'SAVE10' } });
    const apply = screen.getByRole('button', { name: 'Apply' });
    act(() => { fireEvent.click(apply); fireEvent.click(apply); });
    await act(async () => { d.resolve({ success: true }); });
    expect(redeemDiscountCode).toHaveBeenCalledTimes(1);
    expect(onApplied).toHaveBeenCalledTimes(1);
  });

  it('drops a preview for a code that was edited while it was in flight', async () => {
    const d = deferred();
    previewDiscountCode.mockReturnValue(d.promise);
    render(<DiscountRedeem subscription={SUB} canManage onApplied={jest.fn()} />);
    const box = screen.getByLabelText('Discount code');
    fireEvent.change(box, { target: { value: 'OLD' } });
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    // The box is disabled while a preview runs, but an edit can still land
    // (autofill, a script) — model it directly.
    fireEvent.change(box, { target: { value: 'NEW' } });
    await act(async () => { d.resolve({ success: true, data: { applied: '10% off', priceBreakdown: BREAKDOWN } }); });
    expect(screen.queryByText('10% off')).not.toBeInTheDocument();
  });
});
