// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { Badge, type BadgeColor } from '@/components/ui/Badge';
import { Breadcrumb } from '@/components/ui/Breadcrumb';
import { Checkbox } from '@/components/ui/Checkbox';
import { FormField } from '@/components/ui/FormField';
import { Input } from '@/components/ui/Input';
import { SearchInput } from '@/components/ui/SearchInput';
import { Select } from '@/components/ui/Select';
import { Switch } from '@/components/ui/Switch';
import { Textarea } from '@/components/ui/Textarea';
import { DARK, MOBILE } from '../catalog';

const BADGE_COLORS: readonly BadgeColor[] = ['green', 'red', 'gray', 'blue', 'purple', 'yellow', 'indigo'];

function FormControls() {
  const [query, setQuery] = useState('checkout');
  const [notify, setNotify] = useState(true);
  return (
    <div className="max-w-md space-y-5">
      <Breadcrumb items={[{ label: 'Pipelines', href: '/dashboard/pipelines' }, { label: 'checkout-service' }]} />
      <SearchInput value={query} onChange={setQuery} onClear={() => setQuery('')} aria-label="Search pipelines" />
      <FormField label="Name" required hint="Lowercase letters, digits and dashes.">
        <Input defaultValue="checkout-service" />
      </FormField>
      <FormField label="Repository" error="That repository is not connected.">
        <Input defaultValue="github.com/acme/checkout" />
      </FormField>
      <FormField label="Webhook secret" success="Verified a moment ago.">
        <Input type="password" defaultValue="s3cret-value" />
      </FormField>
      <FormField label="Runner">
        <Select defaultValue="arm64">
          <option value="arm64">CodeBuild (arm64)</option>
          <option value="x86">CodeBuild (x86_64)</option>
        </Select>
      </FormField>
      <FormField label="Notes">
        <Textarea rows={3} defaultValue="Deploys to staging first." />
      </FormField>
      <label className="flex items-center gap-2 text-sm text-fg">
        <Checkbox defaultChecked /> Run on every push
      </label>
      <div className="flex items-center gap-3 text-sm text-fg">
        <Switch checked={notify} onChange={setNotify} aria-label="Email me when a run fails" />
        Email me when a run fails
      </div>
      <div className="flex flex-wrap gap-2">
        {BADGE_COLORS.map((color) => <Badge key={color} color={color}>{color}</Badge>)}
      </div>
    </div>
  );
}

const meta = {
  title: 'Primitives/Forms',
  component: FormControls,
} satisfies Meta<typeof FormControls>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Controls: Story = {};

export const Dark: Story = { ...DARK };

export const Mobile: Story = { ...MOBILE };

export const Disabled: Story = {
  render: () => (
    <div className="max-w-md space-y-4">
      <FormField label="Name"><Input disabled defaultValue="checkout-service" /></FormField>
      <div className="flex items-center gap-3 text-sm text-fg">
        <Switch checked disabled onChange={() => {}} aria-label="Locked setting" /> Locked by policy
      </div>
    </div>
  ),
};
