// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { ReactNode } from 'react';
import { BaseAlert } from './BaseAlert';

interface ErrorAlertProps {
  /** Error text (or rich copy with a link). Renders nothing when falsy, so
   *  callers can pass state directly. */
  message?: ReactNode;
  /** When provided, renders a "Dismiss" link that invokes this. */
  onDismiss?: () => void;
  /** When provided, renders a "Retry" action beside Dismiss. Pass the list's
   *  `refresh` so a failed load isn't a dead end with a page reload as the
   *  only way forward. */
  onRetry?: () => void;
  /** The retry action's label (default "Retry"), e.g. "Regenerate". */
  retryLabel?: string;
  className?: string;
}

/**
 * The `.alert-error` banner (a thin wrapper over {@link BaseAlert}). Renders
 * `null` when there's no message, so `<ErrorAlert message={error} onDismiss={…}/>`
 * renders nothing for an empty message.
 */
export function ErrorAlert({ message, onDismiss, onRetry, retryLabel, className }: ErrorAlertProps) {
  return <BaseAlert variant="error" message={message ?? undefined} onDismiss={onDismiss} onRetry={onRetry} retryLabel={retryLabel} className={className} />;
}
