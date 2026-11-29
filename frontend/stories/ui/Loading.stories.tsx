// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { LoadingPage, LoadingSpinner, PanelLoading } from '@/components/ui/Loading';
import { Skeleton } from '@/components/ui/Skeleton';
import { TabbedPageLoading } from '@/components/ui/TabbedPage';
import { DARK, MOBILE } from '../catalog';

const meta = {
  title: 'Primitives/Loading',
  component: LoadingSpinner,
} satisfies Meta<typeof LoadingSpinner>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Spinners: Story = {
  render: () => (
    <div className="flex items-center gap-6">
      <LoadingSpinner size="sm" label="Loading builds" />
      <LoadingSpinner size="md" label="Loading builds" />
      <LoadingSpinner size="lg" label="Loading builds" />
    </div>
  ),
};

/** `next/dynamic`'s placeholder for a lazily loaded tab panel. */
export const Panel: Story = { render: () => <PanelLoading /> };

export const PanelDark: Story = { ...DARK, render: () => <PanelLoading /> };

/**
 * A tabbed page's placeholder for a tab body still loading. Here the dashboard
 * shell is the catalogue's static stand-in (.storybook/mocks/DashboardLayout.tsx).
 */
export const TabbedPage: Story = { parameters: { layout: 'fullscreen' }, render: () => <TabbedPageLoading /> };

export const TabbedPageMobile: Story = { ...MOBILE, parameters: { layout: 'fullscreen' }, render: () => <TabbedPageLoading /> };

export const FullPage: Story = { parameters: { layout: 'fullscreen' }, render: () => <LoadingPage message="Signing you in…" /> };

export const FullPageDark: Story = { ...DARK, parameters: { layout: 'fullscreen' }, render: () => <LoadingPage /> };

export const Skeletons: Story = {
  render: () => (
    <div className="max-w-md space-y-3">
      <Skeleton className="h-6 w-1/2" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-5/6" />
    </div>
  ),
};
