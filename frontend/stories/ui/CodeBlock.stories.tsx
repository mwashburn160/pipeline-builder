// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { CodeBlock, EndpointChip } from '@/components/ui/CodeBlock';
import { DARK, MOBILE } from '../catalog';

const meta = {
  title: 'Primitives/CodeBlock',
  component: CodeBlock,
  args: {
    language: 'bash',
    code: 'pnpm dlx @pipeline-builder/pipeline-manager auth login\npipeline-manager pipeline synth --id checkout-service',
    className: 'max-w-xl',
  },
} satisfies Meta<typeof CodeBlock>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const Dark: Story = { ...DARK };

export const NoLanguage: Story = { args: { language: undefined } };

export const NotCopyable: Story = { args: { copyable: false, language: 'http', code: 'POST /api/pipelines/checkout-service/runs' } };

/** A long line scrolls sideways inside a focusable region. */
export const LongLine: Story = {
  args: {
    language: 'http',
    code: 'curl -H "Authorization: Bearer $TOKEN" "https://pipelines.example.com/api/pipelines?limit=50&offset=0&sort=-updatedAt&fields=id,name,status,branch,updatedAt"',
  },
};

export const LongLineMobile: Story = { ...MOBILE, args: { ...LongLine.args } };

export const Endpoint: Story = {
  render: () => <p className="text-sm text-fg-muted">Routed through <EndpointChip>/api/billing</EndpointChip> on the gateway.</p>,
};
