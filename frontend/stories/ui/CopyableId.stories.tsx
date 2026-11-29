// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { CopyableId } from '@/components/ui/CopyableId';
import { CopyButton } from '@/components/ui/CopyButton';
import { DARK } from '../catalog';

const ID = '665f1c2ab3d4e5f6a7b8c9d0';

const meta = {
  title: 'Primitives/CopyableId',
  component: CopyableId,
  args: { value: ID, label: 'Copy pipeline id' },
  argTypes: { size: { control: 'inline-radio', options: ['sm', 'md', 'lg'] } },
} satisfies Meta<typeof CopyableId>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

/** Shows a short form, copies the full id. */
export const Truncated: Story = { args: { display: `…${ID.slice(-6)}` } };

export const Sizes: Story = {
  render: (args) => (
    <div className="flex flex-col gap-2">
      <CopyableId {...args} size="sm" />
      <CopyableId {...args} size="md" />
      <CopyableId {...args} size="lg" />
    </div>
  ),
};

export const Dark: Story = { ...DARK };

/** The larger sibling for one-off "copy this command" boxes. */
export const Button: Story = { render: () => <CopyButton text="pipeline-manager deploy --id checkout-service" /> };
