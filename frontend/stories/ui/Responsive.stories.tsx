// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { X } from 'lucide-react';
import { Badge } from '@/components/ui/Badge';
import { BELOW_LG, BELOW_SM, TAP_TARGET, useMediaQuery } from '@/components/ui/responsive';
import { DARK, MOBILE } from '../catalog';

/**
 * The responsive helpers: `useMediaQuery` with the two breakpoints the app
 * switches RENDERED layout on, and `TAP_TARGET`, the 44px phone hit area.
 * Resize the viewport (toolbar) to watch the readings change.
 */
function ResponsiveHelpers() {
  const belowSm = useMediaQuery(BELOW_SM);
  const belowLg = useMediaQuery(BELOW_LG);
  return (
    <div className="max-w-lg space-y-6">
      <dl className="grid grid-cols-[auto_1fr] items-center gap-x-4 gap-y-2 text-sm">
        <dt><code>{`useMediaQuery(BELOW_SM)`}</code></dt>
        <dd><Badge color={belowSm ? 'green' : 'gray'}>{String(belowSm)}</Badge> <span className="text-fg-muted">phone, below 640px</span></dd>
        <dt><code>{`useMediaQuery(BELOW_LG)`}</code></dt>
        <dd><Badge color={belowLg ? 'green' : 'gray'}>{String(belowLg)}</Badge> <span className="text-fg-muted">split views show one pane</span></dd>
      </dl>
      <div className="space-y-2">
        <p className="text-sm text-fg-muted">
          <code>TAP_TARGET</code> grows an icon button to 44×44px below <code>sm</code>; the outline shows its hit area.
        </p>
        <button type="button" aria-label="Dismiss" className={`rounded text-fg-subtle outline outline-1 outline-dashed outline-[color:var(--pb-border)] hover:text-fg ${TAP_TARGET}`}>
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
      <div className={belowLg ? 'space-y-3' : 'grid grid-cols-2 gap-3'}>
        <div className="card">List pane</div>
        {!belowLg && <div className="card">Detail pane</div>}
      </div>
    </div>
  );
}

const meta = {
  title: 'Primitives/Responsive',
  component: ResponsiveHelpers,
} satisfies Meta<typeof ResponsiveHelpers>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Desktop: Story = {};

export const Mobile: Story = { ...MOBILE };

export const Tablet: Story = { globals: { viewport: { value: 'tablet', isRotated: false } } };

export const Dark: Story = { ...DARK };
