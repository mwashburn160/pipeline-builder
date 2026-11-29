// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useState, type ComponentProps } from 'react';
import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { fn } from 'storybook/test';
import { SegmentedFilter } from '@/components/ui/SegmentedFilter';
import { TabBar, tabPanelProps, type TabBarItem } from '@/components/ui/TabBar';
import { DARK, MOBILE } from '../catalog';

const ITEMS: readonly TabBarItem[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'runs', label: 'Runs' },
  { id: 'security', label: 'Security' },
  { id: 'settings', label: 'Settings' },
];

const MANY: readonly TabBarItem[] = [
  ...ITEMS,
  { id: 'deploys', label: 'Deployments' },
  { id: 'artifacts', label: 'Artifacts' },
  { id: 'audit', label: 'Audit log' },
  { id: 'webhooks', label: 'Webhooks' },
];

/** State tabs own their selection; the story keeps it so arrow keys and clicks move it. */
function StatefulTabBar({ activeId, onSelect, ...props }: ComponentProps<typeof TabBar>) {
  const [active, setActive] = useState(activeId);
  const prefix = props.idPrefix ?? 'story';
  return (
    <>
      <TabBar
        {...props}
        idPrefix={prefix}
        activeId={active}
        onSelect={(id) => { setActive(id); onSelect?.(id); }}
      />
      <div {...tabPanelProps(prefix, active)} className="text-sm text-fg-muted">
        Panel for <strong>{active}</strong>.
      </div>
    </>
  );
}

const meta = {
  title: 'Primitives/TabBar',
  component: TabBar,
  args: { items: ITEMS, activeId: 'overview', onSelect: fn(), ariaLabel: 'Pipeline sections', idPrefix: 'pipeline' },
  render: (args) => <StatefulTabBar {...args} />,
} satisfies Meta<typeof TabBar>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Underline: Story = {};

export const UnderlineWithDisabled: Story = { args: { disabledIds: ['security'] } };

export const Pill: Story = { args: { variant: 'pill' } };

export const PillWithDisabled: Story = { args: { variant: 'pill', disabledIds: ['runs', 'settings'] } };

/** Navigation tabs (every item has an `href`): a `nav` of links, the current one `aria-current="page"`. */
export const Navigation: Story = {
  args: {
    items: [
      { id: 'queue', label: 'Queue', href: '/dashboard/builds' },
      { id: 'triage', label: 'Triage', href: '/dashboard/builds/triage' },
      { id: 'history', label: 'History', href: '/dashboard/builds/history' },
    ],
    activeId: 'queue',
    disabledIds: ['history'],
  },
  render: (args) => <TabBar {...args} />,
};

export const Dark: Story = { ...DARK, args: { disabledIds: ['security'] } };

export const PillDark: Story = { ...DARK, args: { variant: 'pill', disabledIds: ['security'] } };

/** On a phone the underline bar scrolls sideways inside itself rather than widening the page. */
export const MobileOverflow: Story = { ...MOBILE, args: { items: MANY } };

export const Segmented: StoryObj<typeof SegmentedFilter> = {
  render: function SegmentedStory() {
    const [value, setValue] = useState<'all' | 'active' | 'expired'>('all');
    return (
      <SegmentedFilter
        ariaLabel="Status"
        value={value}
        onChange={setValue}
        options={[
          { value: 'all', label: 'All', count: 42 },
          { value: 'active', label: 'Active', count: 37 },
          { value: 'expired', label: 'Expired', count: 5 },
        ]}
      />
    );
  },
};
