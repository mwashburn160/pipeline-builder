// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { RelativeTime } from '@/components/ui/RelativeTime';
import { DARK } from '../catalog';

/** Offsets from the moment the story renders, so each label reads the same whenever it is opened. */
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

const meta = {
  title: 'Primitives/RelativeTime',
  component: RelativeTime,
  args: { value: ago(5 * 60_000) },
} satisfies Meta<typeof RelativeTime>;

export default meta;
type Story = StoryObj<typeof meta>;

export const MinutesAgo: Story = {};

export const Table: Story = {
  render: () => (
    <dl className="grid max-w-md grid-cols-2 gap-x-6 gap-y-2 text-sm">
      <dt className="text-fg-muted">Just now</dt><dd><RelativeTime value={ago(10_000)} /></dd>
      <dt className="text-fg-muted">Hours</dt><dd><RelativeTime value={ago(3 * 3_600_000)} /></dd>
      <dt className="text-fg-muted">Days</dt><dd><RelativeTime value={ago(4 * 86_400_000)} /></dd>
      <dt className="text-fg-muted">Epoch ms</dt><dd><RelativeTime value={Date.now() - 45 * 86_400_000} /></dd>
      <dt className="text-fg-muted">Date</dt><dd><RelativeTime value={new Date(Date.now() - 400 * 86_400_000)} /></dd>
      <dt className="text-fg-muted">Live (re-renders every 30s)</dt><dd><RelativeTime live value={ago(50_000)} /></dd>
    </dl>
  ),
};

export const Missing: Story = { args: { value: null } };

export const Invalid: Story = { args: { value: 'not-a-date', fallback: 'unknown' } };

export const Dark: Story = { ...DARK, args: { className: 'text-fg' } };
