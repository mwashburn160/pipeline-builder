// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { Input } from '@/components/ui/Input';

interface PrivateRepoFieldsProps {
  value: string;
  onChange: (token: string) => void;
  disabled?: boolean;
  /**
   * The repository answered "private or doesn't exist": the field appears so
   * the token can be added, with the reason under it.
   */
  needsToken?: string | null;
}

/**
 * The access-token field, shown only when it is needed: the repository could
 * not be read (`needsToken`), or a token is already typed — so it does not
 * vanish once the retry with it succeeds. No upfront toggle: a public
 * repository never needs one, and a private one says so on the first try.
 */
export function PrivateRepoFields({ value, onChange, disabled, needsToken }: PrivateRepoFieldsProps) {
  if (!needsToken && !value) return null;
  return (
    <div>
      <Input
        type="password"
        autoComplete="off"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-label="Personal access token"
        placeholder="Personal access token for private repos"
        className="text-sm"
        disabled={disabled}
      />
      {needsToken && <p className="text-xs text-warning-strong mt-1">{needsToken}</p>}
    </div>
  );
}
