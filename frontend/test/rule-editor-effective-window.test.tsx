// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The rule editor refuses an inverted effective window. "From the 20th until
 * the 10th" was saved as-is (the API checks each bound alone), leaving a rule
 * that is never in effect and says nothing about it.
 */

import { describe, it, expect, jest } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen, fireEvent } from '@testing-library/react';
import RuleEditor from '@/components/compliance/RuleEditor';
import type { ComplianceRule } from '@/types/compliance';

const updateComplianceRule = jest.fn<AnyFn>();
jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('@/lib/api', () => ({ __esModule: true, default: { updateComplianceRule: (...a: unknown[]) => updateComplianceRule(...a) } }));

const rule: ComplianceRule = {
  id: 'r1', orgId: 'org-1', name: 'Has summary', priority: 0, target: 'plugin', severity: 'error',
  tags: [], scope: 'org', suppressNotification: false, isActive: true, field: 'name', operator: 'eq', value: 'x',
  createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', createdBy: 'u1',
};

describe('RuleEditor effective window', () => {
  it('refuses an until day before the from day, and saves nothing', async () => {
    render(<RuleEditor rule={rule} onSave={() => {}} onCancel={() => {}} />);
    fireEvent.change(screen.getByLabelText('Effective from'), { target: { value: '2026-12-20' } });
    fireEvent.change(screen.getByLabelText('Effective until'), { target: { value: '2026-12-10' } });
    fireEvent.click(screen.getByRole('button', { name: /save|update/i }));
    expect(await screen.findByText(/Effective until must be on or after Effective from/)).toBeInTheDocument();
    expect(updateComplianceRule).not.toHaveBeenCalled();
  });

  it('bounds each date input by the other', () => {
    render(<RuleEditor rule={rule} onSave={() => {}} onCancel={() => {}} />);
    fireEvent.change(screen.getByLabelText('Effective from'), { target: { value: '2026-12-20' } });
    fireEvent.change(screen.getByLabelText('Effective until'), { target: { value: '2026-12-28' } });
    expect(screen.getByLabelText('Effective until')).toHaveAttribute('min', '2026-12-20');
    expect(screen.getByLabelText('Effective from')).toHaveAttribute('max', '2026-12-28');
  });
});
