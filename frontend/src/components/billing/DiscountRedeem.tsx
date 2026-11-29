// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useState } from 'react';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { useToast } from '@/components/ui/Toast';
import { formatError } from '@/lib/constants';
import { useMutation } from '@/hooks/useMutation';
import { formatCents } from '@/lib/format';
import api, { ApiError } from '@/lib/api';
import type { DiscountPriceBreakdown } from '@/lib/api/domains/billing';
import type { Subscription } from '@/types';

interface DiscountRedeemProps {
  subscription: Subscription;
  /** Mirrors the page's `canChangePlan` — gates the redeem/remove actions. */
  canManage: boolean;
  /** Trigger a billing-data refresh so the applied discount / new period shows. */
  onApplied: () => void;
}

/** True when an error is a 404 — the discounts feature is disabled in this
 *  deployment, so the widget should fail soft (hide itself) rather than error. */
function isNotAvailable(err: unknown): boolean {
  return err instanceof ApiError && err.statusCode === 404;
}

/** Self-service discount-code redemption for the active subscription. Preview is
 *  a dry-run (billing:read); apply/remove mutate (billing:manage). Fails soft to
 *  nothing when the feature is disabled (endpoints 404). */
export function DiscountRedeem({ subscription, canManage, onApplied }: DiscountRedeemProps) {
  const toast = useToast();
  const [code, setCode] = useState('');
  const [preview, setPreview] = useState<{ applied: string; priceBreakdown: DiscountPriceBreakdown } | null>(null);
  // Set when an endpoint 404s (discounts disabled in this deployment) → hide.
  const [unavailable, setUnavailable] = useState(false);

  const recurring = subscription.recurringDiscount;
  const trimmed = code.trim();

  /** A 404 hides the widget (feature off); anything else is toasted. */
  const failSoft = (fallback: string) => (err: unknown) => {
    if (isNotAvailable(err)) setUnavailable(true);
    else toast.error(formatError(err, fallback));
  };

  // Each action is a `useMutation`: a double click on Apply redeems ONCE (a
  // state flag disables the button only a render later). The preview is scoped
  // to the code it priced, so one that lands after the code was edited is
  // dropped instead of describing a code Apply would no longer send.
  const previewQ = useMutation({
    fn: async (c: string) => {
      const res = await api.previewDiscountCode(subscription.id, c);
      // 2xx with no usable payload — don't leave the user staring at a spinner
      // that ended with nothing shown.
      if (!res.success || !res.data) throw new Error(res.message || 'This code could not be previewed');
      return res.data;
    },
    scopeKey: trimmed,
    onSuccess: (data) => setPreview({ applied: data.applied, priceBreakdown: data.priceBreakdown }),
    onError: failSoft('Failed to preview discount code'),
  });
  const apply = useMutation({
    fn: async (c: string) => {
      const res = await api.redeemDiscountCode(subscription.id, c);
      if (!res.success) throw new Error(res.message || 'This code could not be applied');
    },
    onSuccess: () => {
      toast.success('Discount applied');
      setCode('');
      setPreview(null);
      onApplied();
    },
    onError: failSoft('Failed to apply discount code'),
  });
  const remove = useMutation({
    fn: async (discountId: string) => {
      const res = await api.removeSubscriptionDiscount(subscription.id, discountId);
      if (!res.success) throw new Error(res.message || 'Could not remove the discount');
    },
    onSuccess: () => {
      toast.success('Recurring discount removed');
      onApplied();
    },
    onError: failSoft('Failed to remove discount'),
  });
  // One action at a time: previewing doesn't spin Apply/Remove, but none of
  // them may start while another is in flight.
  const busy = previewQ.pending || apply.pending || remove.pending;

  if (unavailable) return null;

  const handlePreview = () => { if (trimmed) void previewQ.run(trimmed); };
  const handleApply = () => { if (trimmed) void apply.run(trimmed); };
  const handleRemove = () => { if (recurring) void remove.run(recurring.discountId); };

  // Readable label for the standing recurring discount.
  const recurringLabel = recurring
    ? recurring.unit === 'percent' ? `${recurring.value}% off` : formatCents(recurring.value, subscription.currency)
    : null;

  return (
    <Card>
      <h2 className="h2 mb-1">Discount</h2>
      <p className="text-sm text-fg-muted mb-4">
        Have a discount code? Apply it as a usage credit against your bill.
      </p>

      {recurring && (
        <div className="mb-4 flex items-center justify-between gap-3 rounded-md bg-success-bg px-3 py-2">
          <div className="text-sm text-success">
            <span className="font-medium">Active recurring discount</span>
            <span className="ml-2">{recurringLabel}</span>
          </div>
          <Button
            variant="danger-outline"
            size="sm"
            loading={remove.pending}
            disabled={!canManage || busy}
            onClick={handleRemove}
          >
            Remove
          </Button>
        </div>
      )}

      <div className="flex items-center gap-2">
        <Input
          value={code}
          onChange={(e) => { setCode(e.target.value); setPreview(null); }}
          placeholder="Enter discount code"
          disabled={!canManage || busy}
          className="flex-1"
          aria-label="Discount code"
        />
        <Button
          variant="secondary"
          size="sm"
          loading={previewQ.pending}
          disabled={!canManage || busy || !trimmed}
          onClick={handlePreview}
        >
          Preview
        </Button>
        <Button
          variant="primary"
          size="sm"
          loading={apply.pending}
          disabled={!canManage || busy || !trimmed}
          onClick={handleApply}
        >
          Apply
        </Button>
      </div>

      {preview && (
        <div className="mt-4 rounded-md border border-default p-3">
          <p className="text-sm text-fg">
            Applies as: <span className="font-medium">{preview.applied}</span>
          </p>
          <dl className="mt-2 space-y-1">
            {(preview.priceBreakdown.items ?? []).map((item, i) => (
              <div key={i} className="flex items-center justify-between gap-4 text-sm">
                <dt className="text-fg-muted">{item.label}</dt>
                <dd className="text-fg tabular-nums text-right">{formatCents(item.cents, preview.priceBreakdown.currency)}</dd>
              </div>
            ))}
            <div className="flex items-center justify-between gap-4 text-sm border-t border-default pt-1 mt-1 font-medium">
              <dt className="text-fg">Total ({preview.priceBreakdown.interval})</dt>
              <dd className="text-fg tabular-nums text-right">{formatCents(preview.priceBreakdown.totalCents, preview.priceBreakdown.currency)}</dd>
            </div>
            {preview.priceBreakdown.creditRemainingCents > 0 && (
              <div className="flex items-center justify-between gap-4 text-xs text-fg-muted">
                <dt>Credit remaining</dt>
                <dd className="tabular-nums text-right">{formatCents(preview.priceBreakdown.creditRemainingCents, preview.priceBreakdown.currency)}</dd>
              </div>
            )}
          </dl>
        </div>
      )}

      {!canManage && (
        <p className="mt-3 text-sm text-fg-muted">
          Contact an organization admin to redeem a discount code.
        </p>
      )}
    </Card>
  );
}
