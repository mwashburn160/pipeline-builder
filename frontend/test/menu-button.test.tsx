// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * MenuButton — the shared menu (top bar's avatar / Help menus, the create
 * dialog's split button and ⋯ More): keyboard opening, a disabled trigger,
 * disabled rows with a reason, and opening above its trigger.
 */

import { describe, it, expect, jest } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { FileJson, Rocket } from 'lucide-react';
import { MenuButton, MenuItem } from '@/components/ui/MenuButton';

function Harness({ disabled = false, onDeploy = jest.fn<AnyFn>(), reason }: { disabled?: boolean; onDeploy?: AnyFn; reason?: string }) {
  return (
    <MenuButton label="More create options" trigger={<span>▾</span>} placement="above" align="left" disabled={disabled}>
      {(close) => (
        <>
          <MenuItem icon={Rocket} disabled={!!reason} description={reason} onSelect={() => { close(); onDeploy(); }}>Create and deploy</MenuItem>
          <MenuItem icon={FileJson} onSelect={close}>Preview JSON</MenuItem>
        </>
      )}
    </MenuButton>
  );
}

describe('MenuButton', () => {
  it('ArrowDown on the closed trigger opens it with focus on the first row; the arrows move on', async () => {
    render(<Harness />);
    const trigger = screen.getByRole('button', { name: 'More create options' });
    trigger.focus();
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    const first = await screen.findByRole('menuitem', { name: 'Create and deploy' });
    await waitFor(() => expect(first).toHaveFocus());
    fireEvent.keyDown(first, { key: 'ArrowDown' });
    expect(screen.getByRole('menuitem', { name: 'Preview JSON' })).toHaveFocus();
  });

  it('opens above its trigger, lined up on the left, when asked', () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'More create options' }));
    expect(screen.getByRole('menu').className).toMatch(/bottom-full/);
    expect(screen.getByRole('menu').className).toMatch(/left-0/);
  });

  it('a disabled trigger does not open', () => {
    render(<Harness disabled />);
    const trigger = screen.getByRole('button', { name: 'More create options' });
    expect(trigger).toBeDisabled();
    fireEvent.click(trigger);
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('a disabled row is reachable, explains itself, and does nothing', () => {
    const onDeploy = jest.fn<AnyFn>();
    render(<Harness onDeploy={onDeploy} reason="Deploying needs MFA" />);
    fireEvent.click(screen.getByRole('button', { name: 'More create options' }));
    const row = screen.getByRole('menuitem', { name: 'Create and deploy' });
    expect(row).toHaveAttribute('aria-disabled', 'true');
    expect(row).not.toBeDisabled();
    expect(row).toHaveAccessibleDescription('Deploying needs MFA');
    fireEvent.click(row);
    expect(onDeploy).not.toHaveBeenCalled();
    expect(screen.getByRole('menu')).toBeInTheDocument();
  });
});
