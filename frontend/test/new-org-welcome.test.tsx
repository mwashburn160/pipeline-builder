// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The onboarding card's dismiss control is named by the words it shows
 * (WCAG 2.5.3 Label in Name): "click Don't show again" in voice control must
 * find it. An aria-label of "Dismiss onboarding card" replaced that name.
 */

import { describe, it, expect, jest } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { fireEvent, render, screen } from '@testing-library/react';
import { NewOrgWelcome } from '../src/components/dashboard/NewOrgWelcome';
import type { OnboardingSignals } from '../src/lib/onboarding';

describe('NewOrgWelcome', () => {
  it('names its dismiss button by its visible text', () => {
    const onDismiss = jest.fn<AnyFn>();
    render(<NewOrgWelcome signals={{} as OnboardingSignals} onDismiss={onDismiss} />);
    fireEvent.click(screen.getByRole('button', { name: /^don't show again/i }));
    expect(onDismiss).toHaveBeenCalled();
  });
});
