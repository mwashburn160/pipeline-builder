// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useState } from 'react';
import Link from 'next/link';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { FormField } from '@/components/ui/FormField';
import { Textarea } from '@/components/ui/Textarea';
import { useToast } from '@/components/ui/Toast';
import { useMutation } from '@/hooks/useMutation';
import api from '@/lib/api';
import type { PluginSummary } from '@/lib/api/domains/plugins';
import { formatError } from '@/lib/constants';
import { ErrorAlert } from '@/components/ui/ErrorAlert';
import { InfoAlert } from '@/components/ui/InfoAlert';
import { TOOLCHAIN_CONSOLE_HREF } from '@/lib/toolchain-console';
import { isManagedToolchainVersion, type PluginLifecycleAction } from './plugin-lifecycle';

/** Max length of a deprecation message / yank reason (server: 500). */
const LIFECYCLE_TEXT_MAX = 500;

/**
 * Why a managed toolchain version (`pipeline-bootstrap`, `cdk-synth`) offers no
 * default / deprecate / yank / delete controls: its releases are managed as a
 * pair in the Toolchain console, and the plugin routes refuse them.
 */
const TOOLCHAIN_MANAGED_NOTE = 'This is a managed toolchain plugin. Its releases (default, deprecate, yank and delete) are managed in the Toolchain console.';

/**
 * {@link TOOLCHAIN_MANAGED_NOTE}, with "Toolchain console" a link for those who
 * can open it (`toolchain:operate`, system org) and plain text for everyone
 * else — a link that lands on "access denied" only advertises the surface.
 */
export function ToolchainManagedNote({ canOperateToolchain }: { canOperateToolchain: boolean }) {
  if (!canOperateToolchain) return <InfoAlert message={TOOLCHAIN_MANAGED_NOTE} />;
  return (
    <InfoAlert
      message={(
        <span data-testid="toolchain-managed-note">
          This is a managed toolchain plugin. Its releases (default, deprecate, yank and delete) are managed in the{' '}
          <Link href={TOOLCHAIN_CONSOLE_HREF} className="font-medium underline">Toolchain console</Link>.
        </span>
      )}
    />
  );
}

const COPY: Record<PluginLifecycleAction, { title: string; confirm: string; done: string; failed: string }> = {
  deprecate: { title: 'Deprecate version', confirm: 'Deprecate', done: 'Version deprecated', failed: 'Failed to deprecate version' },
  undeprecate: { title: 'Clear deprecation', confirm: 'Clear deprecation', done: 'Deprecation cleared', failed: 'Failed to clear deprecation' },
  yank: { title: 'Yank version', confirm: 'Yank', done: 'Version yanked', failed: 'Failed to yank version' },
  unyank: { title: 'Unyank version', confirm: 'Unyank', done: 'Version unyanked', failed: 'Failed to unyank version' },
};

/**
 * The unyank refusals worth more than the server's sentence: a version
 * published to the ecosystem is unyanked through the ecosystem, and a version
 * someone else already unyanked just needs a refresh.
 */
function unyankError(err: unknown): string | null {
  const code = (err as { code?: string } | null)?.code;
  if (code === 'PLUGIN_VERSION_FROZEN') {
    return 'This version is published to the ecosystem — request the unyank from its ecosystem listing instead.';
  }
  if (code === 'CONFLICT') return 'This version is no longer yanked — refresh the list.';
  return null;
}

/**
 * Confirm a version-lifecycle action and run it: deprecate (with an optional
 * message for users), clear a deprecation, yank (with a required reason), or
 * unyank (optional reason).
 * The server enforces the same gates as edit (`plugins:write`, `plugins:publish`
 * for a public version); a version published to the ecosystem refuses a yank
 * or an unyank with 409, surfaced here as the error.
 */
export function PluginLifecycleModal({ plugin, action, onClose, onDone, canOperateToolchain = false }: {
  plugin: PluginSummary;
  action: PluginLifecycleAction;
  /** Holds `toolchain:operate`: the managed-toolchain note links to the console. */
  canOperateToolchain?: boolean;
  onClose: () => void;
  onDone: () => void;
}) {
  const toast = useToast();
  const [text, setText] = useState('');
  const copy = COPY[action];
  const ref = `${plugin.name}@${plugin.version}`;
  const managed = isManagedToolchainVersion(plugin);

  // One write at a time (a second confirm before the dialog re-renders joins
  // the first); a step-up refusal goes to the global dialog, not the error line.
  const lifecycle = useMutation({
    fn: async (trimmed: string) => {
      if (action === 'yank') {
        const res = await api.yankPlugin(plugin.id, trimmed);
        const promoted = res.data?.promotedDefault;
        toast.success(promoted ? `${copy.done}; ${plugin.name}@${promoted.version} is now the default` : copy.done);
      } else if (action === 'unyank') {
        await api.unyankPlugin(plugin.id, trimmed || undefined);
        toast.success(copy.done);
      } else if (action === 'deprecate') {
        await api.deprecatePlugin(plugin.id, trimmed ? { deprecated: true, message: trimmed } : { deprecated: true });
        toast.success(copy.done);
      } else {
        await api.deprecatePlugin(plugin.id, { deprecated: false });
        toast.success(copy.done);
      }
    },
    scopeKey: plugin.id,
    formatError: (err) => (action === 'unyank' ? unyankError(err) : null) ?? formatError(err, copy.failed),
    onSuccess: () => {
      onDone();
      onClose();
    },
  });
  const loading = lifecycle.pending;
  const error = lifecycle.error;

  const submit = async () => {
    const trimmed = text.trim();
    if (action === 'yank' && !trimmed) {
      lifecycle.setError('A reason is required.');
      return;
    }
    await lifecycle.run(trimmed);
  };

  if (managed) {
    // Never offered for a managed version (lifecycleActionsFor), but if it is
    // reached anyway it explains instead of sending a request the API refuses.
    return (
      <ConfirmDialog title={copy.title} confirmLabel="Close" tone="primary" onConfirm={onClose} onCancel={onClose}>
        <ToolchainManagedNote canOperateToolchain={canOperateToolchain} />
      </ConfirmDialog>
    );
  }

  return (
    <ConfirmDialog
      title={copy.title}
      confirmLabel={copy.confirm}
      tone={action === 'yank' ? 'danger' : 'primary'}
      loading={loading}
      onConfirm={() => void submit()}
      onCancel={onClose}
    >
      {action === 'deprecate' && (
        <p>
          <strong className="text-fg">{ref}</strong> keeps resolving, but synth prints a warning, AI suggestions stop
          offering it, and the organizations whose pipelines use it are notified.
        </p>
      )}
      {action === 'undeprecate' && (
        <p><strong className="text-fg">{ref}</strong> will no longer be marked deprecated.</p>
      )}
      {action === 'yank' && (
        <p>
          <strong className="text-fg">{ref}</strong> stops resolving for version ranges, <code>latest</code> and the
          default. Pipelines pinned to exactly this version still resolve it, with a warning showing your reason.
          {plugin.isDefault ? ' The next version becomes the default.' : ''} You can unyank it later from this list.
        </p>
      )}
      {action === 'unyank' && (
        <p>
          <strong className="text-fg">{ref}</strong> resolves for version ranges and <code>latest</code> again
          {plugin.deprecatedAt ? ', still marked deprecated' : ''}. It does not become the default again — set that
          separately if you want it back.
        </p>
      )}
      {action !== 'undeprecate' && (
        <FormField
          label={action === 'yank' ? 'Reason' : action === 'unyank' ? 'Reason (optional, kept in the audit trail)' : 'Message for users (optional)'}
          required={action === 'yank'}
          error={error ?? undefined}
        >
          <Textarea
            rows={3}
            maxLength={LIFECYCLE_TEXT_MAX}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={action === 'yank' ? 'e.g. Leaks credentials in build logs; use 1.2.1' : action === 'unyank' ? 'e.g. Yanked by mistake' : 'e.g. Use 2.x — 1.x is no longer maintained'}
          />
        </FormField>
      )}
      {action === 'undeprecate' && <ErrorAlert message={error} />}
    </ConfirmDialog>
  );
}
