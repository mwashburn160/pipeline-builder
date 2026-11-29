// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useState } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { Input } from '@/components/ui/Input';

interface PrivateRepoFieldsProps {
  value: string;
  onChange: (token: string) => void;
  disabled?: boolean;
  /**
   * The repository answered "private or doesn't exist": the field opens (and
   * stays open) so the token can be added, with the reason under it.
   */
  needsToken?: string | null;
}

/**
 * "Private repository?" disclosure with the access-token field behind it.
 * The collapse is local state, opened from outside only when the analysis
 * says the repository needs a token (`needsToken`).
 */
export function PrivateRepoFields({ value, onChange, disabled, needsToken }: PrivateRepoFieldsProps) {
  const [toggled, setOpen] = useState(false);
  const open = toggled || !!needsToken;
  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="flex items-center text-xs text-fg-muted hover:text-fg"
      >
        {open ? <ChevronUp className="w-3 h-3 mr-1" /> : <ChevronDown className="w-3 h-3 mr-1" />}
        Private repository?
      </button>
      {open && (
        <div className="mt-2">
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
      )}
    </div>
  );
}
