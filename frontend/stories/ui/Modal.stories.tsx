// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { AlertTriangle } from 'lucide-react';
import { fn } from 'storybook/test';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { FormField } from '@/components/ui/FormField';
import { Input } from '@/components/ui/Input';
import { Modal } from '@/components/ui/Modal';
import { ModalFooter } from '@/components/ui/ModalFooter';
import { SideDrawer } from '@/components/ui/SideDrawer';
import { DARK, MOBILE, MOBILE_DARK } from '../catalog';

function EditForm() {
  return (
    <div className="space-y-4">
      <FormField label="Pipeline name" required>
        <Input defaultValue="checkout-service" />
      </FormField>
      <FormField label="Description" hint="Shown on the pipeline list.">
        <Input defaultValue="Builds and deploys the checkout API." />
      </FormField>
    </div>
  );
}

const LONG_BODY = Array.from({ length: 30 }, (_, i) => (
  <p key={i} className="text-sm text-fg-muted mb-3">
    Paragraph {i + 1}: a long body scrolls between the pinned header and footer, so Save stays on screen at any window height.
  </p>
));

const meta = {
  title: 'Primitives/Modal',
  component: Modal,
  parameters: { layout: 'fullscreen' },
  args: {
    title: 'Edit pipeline',
    onClose: fn(),
    children: <EditForm />,
    footer: <ModalFooter onCancel={fn()} onConfirm={fn()} />,
  },
} satisfies Meta<typeof Modal>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Desktop: Story = {};

export const DesktopDark: Story = { ...DARK };

export const WithTitleIcon: Story = {
  args: {
    title: 'Rotate signing key?',
    titleIcon: <AlertTriangle className="h-5 w-5 text-warning shrink-0" />,
    children: <p className="text-sm text-fg-muted">Builds signed with the old key keep verifying for 24 hours.</p>,
    footer: <ModalFooter onCancel={fn()} onConfirm={fn()} confirmLabel="Rotate" confirmVariant="danger" />,
  },
};

/** A long body scrolls; the header and footer stay pinned, and the body is a focusable region while it overflows. */
export const LongContent: Story = { args: { tall: true, maxWidth: 'max-w-2xl', children: LONG_BODY } };

/** Below `sm` every dialog is a full-height sheet: header at the top, footer at the bottom. */
export const MobileSheet: Story = { ...MOBILE };

export const MobileSheetLongContent: Story = { ...MOBILE, args: { children: LONG_BODY } };

export const MobileSheetDark: Story = { ...MOBILE_DARK };

/** Unsaved edits: Escape, the backdrop and the X ask before discarding. Press Escape to see the prompt. */
export const DirtyForm: Story = { args: { dirty: true } };

export const Confirm: StoryObj<typeof ConfirmDialog> = {
  render: () => (
    <ConfirmDialog title="Reduce seats?" tone="danger" confirmLabel="Reduce" onConfirm={fn()} onCancel={fn()}>
      <p>Two members lose access at the end of the billing period.</p>
    </ConfirmDialog>
  ),
};

/** Named by its title when no `ariaLabel` is given. */
export const Drawer: StoryObj<typeof SideDrawer> = {
  render: () => (
    <SideDrawer title="Build #1284" subtitle="checkout-service · main" onClose={fn()}>
      <p className="text-sm text-fg-muted">The right-edge detail drawer shares the dialog focus trap and scroll lock.</p>
    </SideDrawer>
  ),
};
