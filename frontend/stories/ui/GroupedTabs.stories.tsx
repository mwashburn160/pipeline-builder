// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { GroupedTabs, type GroupedTabItem } from '@/components/ui/GroupedTabs';
import { DARK, MOBILE } from '../catalog';

type Tab = 'overview' | 'security' | 'settings';
type Section = 'findings' | 'sbom' | 'policies' | 'general' | 'danger';

const ITEMS: readonly GroupedTabItem<Tab, Section>[] = [
  { id: 'overview', label: 'Overview', name: 'Overview' },
  {
    id: 'security', label: 'Security', name: 'Security',
    sections: [
      { id: 'findings', label: 'Findings' },
      { id: 'sbom', label: 'SBOM' },
      { id: 'policies', label: 'Policies' },
    ],
  },
  {
    id: 'settings', label: 'Settings', name: 'Settings',
    sections: [
      { id: 'general', label: 'General' },
      { id: 'danger', label: 'Danger zone' },
    ],
  },
];

/** The first section of a tab, or `null` for a tab without a sub-tab row. */
function firstSection(tab: Tab): Section | null {
  return ITEMS.find((item) => item.id === tab)?.sections?.[0]?.id ?? null;
}

function GroupedTabsDemo({ initialTab }: { initialTab: Tab }) {
  const [tab, setTab] = useState<Tab>(initialTab);
  const [section, setSection] = useState<Section | null>(firstSection(initialTab));
  return (
    <GroupedTabs
      items={ITEMS}
      tab={tab}
      section={section}
      idPrefix="plugin"
      ariaLabel="Plugin sections"
      onSelect={(nextTab, nextSection) => {
        setTab(nextTab);
        setSection(nextSection ?? firstSection(nextTab));
      }}
    >
      <p className="text-sm text-fg-muted">
        Content for <strong>{tab}</strong>{section ? <> → <strong>{section}</strong></> : null}.
      </p>
    </GroupedTabs>
  );
}

const meta = {
  title: 'Primitives/GroupedTabs',
  component: GroupedTabsDemo,
  args: { initialTab: 'security' },
} satisfies Meta<typeof GroupedTabsDemo>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Underline top level, pill sub-tabs for the active tab's sections. */
export const WithSections: Story = {};

/** A tab with no sections shows no second row. */
export const WithoutSections: Story = { args: { initialTab: 'overview' } };

export const Dark: Story = { ...DARK };

export const Mobile: Story = { ...MOBILE };
