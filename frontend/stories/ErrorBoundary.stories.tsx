// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { fn } from 'storybook/test';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { DARK, MOBILE } from './catalog';

/** Throws while rendering, so the boundary shows its fallback card. */
function Broken(): never {
  throw new Error('Cannot read properties of undefined (reading "stages")');
}

const meta = {
  title: 'Shell/ErrorBoundary',
  component: ErrorBoundary,
  args: { boundary: 'page', route: '/dashboard/pipelines/[id]', children: <Broken /> },
} satisfies Meta<typeof ErrorBoundary>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The page-sized card: announced (`role="alert"`), with a native Retry that remounts the subtree. */
export const PageFallback: Story = {};

export const PageFallbackDark: Story = { ...DARK };

export const PageFallbackMobile: Story = { ...MOBILE };

/** The inline card a chart or panel falls back to. */
export const Compact: Story = {
  args: { boundary: 'chart', compact: true, label: 'Log volume', className: 'max-w-sm' },
};

export const CompactWithClose: Story = {
  args: { boundary: 'ask-panel', compact: true, label: 'The Ask panel', onDismiss: fn(), className: 'max-w-sm' },
};

export const CompactDark: Story = { ...DARK, args: { ...Compact.args } };

export const CustomFallback: Story = {
  args: { fallback: <p className="text-sm text-fg-muted">This widget is unavailable right now.</p> },
};

export const NoError: Story = { args: { children: <p className="text-sm text-fg">Children render normally until one throws.</p> } };
