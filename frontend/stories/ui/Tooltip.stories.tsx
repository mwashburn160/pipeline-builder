// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { Info } from 'lucide-react';
import { Tooltip } from '@/components/ui/Tooltip';
import { DARK } from '../catalog';

const meta = {
  title: 'Primitives/Tooltip',
  component: Tooltip,
  args: {
    content: 'Builds older than 30 days are archived',
    delay: 0,
    children: (
      <button type="button" className="btn btn-secondary">
        <Info className="mr-1.5 h-4 w-4" aria-hidden="true" /> Retention
      </button>
    ),
  },
  decorators: [(Story) => <div className="py-10"><Story /></div>],
  // Shown on hover and on keyboard focus; the play step focuses the trigger.
  play: async ({ canvas, userEvent }) => {
    await userEvent.tab();
    await canvas.findByRole('tooltip');
  },
} satisfies Meta<typeof Tooltip>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const Dark: Story = { ...DARK };

/** Sentence-length content wraps and caps its width. */
export const Multiline: Story = {
  args: {
    multiline: true,
    content: 'Archived builds keep their logs and artifacts for a year, then only the summary row is kept for audit.',
  },
};

/** Near the right edge the bubble flips to the left of the trigger. */
export const FlipsAtRightEdge: Story = {
  decorators: [(Story) => <div className="flex justify-end py-10"><Story /></div>],
};
