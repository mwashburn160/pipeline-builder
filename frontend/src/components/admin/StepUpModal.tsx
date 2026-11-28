// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import dynamic from 'next/dynamic';
import type { StepUpModalProps } from './StepUpDialog';

export type { StepUpModalProps } from './StepUpDialog';

/**
 * Re-verification prompt before a gated action — see `StepUpDialog` for the
 * contract. Every call site renders this only while a step-up is wanted, so the
 * dialog's code is fetched on first need instead of riding in the first-load JS
 * of each of the 60-odd screens that can ask for one (the factor picker, passkey
 * ceremony and provider re-auth are ~7 KB gzip with `@simplewebauthn/browser`).
 * The dashboard shell preloads the module on idle, so a refusal mid-action opens
 * it without a network wait. `Modal` focuses the dialog's preferred control and
 * traps Tab once it mounts, exactly as before.
 */
export const StepUpModal = dynamic<StepUpModalProps>(
  () => import('./StepUpDialog').then((mod) => mod.StepUpDialog),
  { ssr: false, loading: () => null },
);
