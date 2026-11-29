// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { CONNECTIONS_CONSOLE_URL, CONNECTION_ARN_MESSAGE, isConnectionArn } from '@pipeline-builder/api-core/pipeline-source';
import { FormField } from '@/components/ui/FormField';
import { Input } from '@/components/ui/Input';

/** Why `value` is not a usable connection ARN (empty counts as missing), else undefined. */
function connectionArnError(value: string): string | undefined {
  return isConnectionArn(value) ? undefined : CONNECTION_ARN_MESSAGE;
}

/**
 * The AWS CodeConnections connection a `codestar` source reads the repository
 * through — the Wizard's source editor and the create review's "Source
 * connection" both use it. There is no listing of the account's connections
 * (the platform holds no AWS access), so it is the ARN, checked with the rule
 * the pipeline service refuses a write by, and a link to create one.
 *
 * `error` overrides the field's own check (e.g. the Wizard's step validation);
 * `showError` false hides the own check until the person has typed.
 */
export function ConnectionArnField({ value, onChange, disabled, error, label = 'Connection ARN *', showError = true }: {
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  error?: string;
  label?: string;
  showError?: boolean;
}) {
  const own = value.trim() ? connectionArnError(value.trim()) : (showError ? CONNECTION_ARN_MESSAGE : undefined);
  return (
    <div>
      <FormField label={label} error={error ?? own}>
        <Input
          type="text"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder="arn:aws:codeconnections:us-east-1:123456789012:connection/…"
          disabled={disabled}
          autoComplete="off"
          className="text-sm"
        />
      </FormField>
      <p className="text-xs text-fg-subtle mt-1">
        An AWS CodeConnections connection to your Git provider (GitHub, GitLab, Bitbucket or a self-managed server), created once per account and reused.{' '}
        <a href={CONNECTIONS_CONSOLE_URL} target="_blank" rel="noopener noreferrer" className="underline">Create one in the AWS console</a>
        {' '}and finish its handshake, then paste its ARN.
      </p>
    </div>
  );
}
