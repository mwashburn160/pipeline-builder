// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { GitBranch } from 'lucide-react';
import { fn } from 'storybook/test';
import { Badge, type BadgeColor } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { DataTable, type Column } from '@/components/ui/DataTable';
import { Pagination } from '@/components/ui/Pagination';
import { RelativeTime } from '@/components/ui/RelativeTime';
import { DARK, MOBILE } from '../catalog';

type Status = 'succeeded' | 'failed' | 'running' | 'queued';

interface PipelineRow {
  id: string;
  name: string;
  branch: string;
  status: Status;
  durationSec: number;
  startedAt: string;
}

const STATUS_COLOR: Record<Status, BadgeColor> = {
  succeeded: 'green', failed: 'red', running: 'blue', queued: 'yellow',
};

/** Fixed timestamps relative to a fixed instant: the table renders the same every time. */
const BASE = Date.UTC(2026, 10, 1, 12, 0, 0);
const ROWS: PipelineRow[] = [
  { id: 'p1', name: 'checkout-service', branch: 'main', status: 'succeeded', durationSec: 412, startedAt: new Date(BASE - 5 * 60_000).toISOString() },
  { id: 'p2', name: 'billing-api', branch: 'release/2.4', status: 'failed', durationSec: 98, startedAt: new Date(BASE - 3 * 3_600_000).toISOString() },
  { id: 'p3', name: 'web-frontend', branch: 'main', status: 'running', durationSec: 63, startedAt: new Date(BASE - 40_000).toISOString() },
  { id: 'p4', name: 'search-indexer', branch: 'feat/vector-index', status: 'queued', durationSec: 0, startedAt: new Date(BASE - 86_400_000).toISOString() },
  { id: 'p5', name: 'notifications', branch: 'main', status: 'succeeded', durationSec: 251, startedAt: new Date(BASE - 2 * 86_400_000).toISOString() },
];

const COLUMNS: Column<PipelineRow>[] = [
  { id: 'name', header: 'Pipeline', locked: true, render: (row) => <span className="font-medium text-fg">{row.name}</span>, sortValue: (row) => row.name },
  { id: 'branch', header: 'Branch', render: (row) => <code className="text-xs">{row.branch}</code>, sortValue: (row) => row.branch },
  { id: 'status', header: 'Status', render: (row) => <Badge color={STATUS_COLOR[row.status]}>{row.status}</Badge>, sortValue: (row) => row.status },
  { id: 'duration', header: 'Duration', render: (row) => `${Math.floor(row.durationSec / 60)}m ${row.durationSec % 60}s`, sortValue: (row) => row.durationSec },
  { id: 'started', header: 'Started', render: (row) => <RelativeTime value={row.startedAt} />, sortValue: (row) => row.startedAt },
];

/** Extra columns that push the table past a narrow container. */
const WIDE_COLUMNS: Column<PipelineRow>[] = [
  ...COLUMNS,
  { id: 'id', header: 'Pipeline id', render: (row) => <code className="text-xs whitespace-nowrap">pl_{row.id}_0f3a9c2e7b14d5</code> },
  { id: 'owner', header: 'Owner', render: () => <span className="whitespace-nowrap">platform-team@example.com</span> },
  { id: 'region', header: 'Region', render: () => <span className="whitespace-nowrap">us-east-1, eu-west-1</span> },
];

const EMPTY_STATE = {
  icon: GitBranch,
  title: 'No pipelines yet',
  description: 'Create a pipeline to build and deploy from a repository.',
  action: <Button size="sm">New pipeline</Button>,
};

const meta = {
  title: 'Primitives/DataTable',
  component: DataTable<PipelineRow>,
  args: {
    data: ROWS,
    columns: COLUMNS,
    isLoading: false,
    emptyState: EMPTY_STATE,
    getRowKey: (row) => row.id,
    animated: false,
  },
} satisfies Meta<typeof DataTable<PipelineRow>>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const SortedByDuration: Story = { args: { defaultSortColumn: 'duration', defaultSortDirection: 'desc' } };

export const ColumnToggle: Story = { args: { showColumnToggle: true } };

export const ClickableRows: Story = { args: { onRowClick: fn() } };

export const Empty: Story = { args: { data: [] } };

export const LoadingSkeleton: Story = { args: { isLoading: true } };

export const LoadingSpinner: Story = { args: { isLoading: true, skeletonRows: 0 } };

/** A failed load is not an empty list: a retry box, never "No pipelines yet". */
export const LoadFailed: Story = { args: { data: [], loadFailed: true, onRetry: fn() } };

/** Wider than its container: the scroller is a named, focusable region the keyboard can scroll. */
export const ScrollRegion: Story = {
  args: { columns: WIDE_COLUMNS, scrollRegionLabel: 'Pipelines' },
  decorators: [(Story) => <div className="max-w-xl"><Story /></div>],
};

export const WithPagination: Story = {
  render: (args) => (
    <div className="space-y-3">
      <DataTable {...args} />
      <Pagination pagination={{ limit: 25, offset: 50, total: 312 }} onPageChange={fn()} onPageSizeChange={fn()} />
    </div>
  ),
};

export const Dark: Story = { ...DARK, args: { showColumnToggle: true } };

export const Mobile: Story = { ...MOBILE, args: { scrollRegionLabel: 'Pipelines' } };
