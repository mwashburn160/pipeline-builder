// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, jest } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { renderHook, act } from '@testing-library/react';
import { useCombobox } from '@/hooks/useCombobox';

type KD = React.KeyboardEvent;
const OPTIONS2 = ['a', 'b'];
const OPTIONS3 = ['a', 'b', 'c'];
const key = (k: string): KD => ({ key: k, preventDefault: () => {} } as unknown as KD);

describe('useCombobox — keyboard navigation + ARIA', () => {
  it('ArrowDown opens and advances; Enter selects the active option', () => {
    const { result } = renderHook(() => useCombobox(() => {}));
    const onSelect = jest.fn<AnyFn>();

    act(() => result.current.handleKeyDown(key('ArrowDown'), OPTIONS3, onSelect));
    expect(result.current.open).toBe(true);
    expect(result.current.activeIndex).toBe(0);

    act(() => result.current.handleKeyDown(key('ArrowDown'), OPTIONS3, onSelect));
    expect(result.current.activeIndex).toBe(1);

    act(() => result.current.handleKeyDown(key('Enter'), OPTIONS3, onSelect));
    expect(onSelect).toHaveBeenCalledWith('b');
  });

  it('ArrowUp clamps at 0; Escape closes and clears the highlight', () => {
    const { result } = renderHook(() => useCombobox(() => {}));
    act(() => result.current.handleKeyDown(key('ArrowDown'), OPTIONS2, () => {}));
    act(() => result.current.handleKeyDown(key('ArrowUp'), OPTIONS2, () => {}));
    act(() => result.current.handleKeyDown(key('ArrowUp'), OPTIONS2, () => {}));
    expect(result.current.activeIndex).toBe(0);

    act(() => result.current.handleKeyDown(key('Escape'), OPTIONS2, () => {}));
    expect(result.current.open).toBe(false);
    expect(result.current.activeIndex).toBe(-1);
  });

  it('inputAriaProps reflect open + active descendant', () => {
    const { result } = renderHook(() => useCombobox(() => {}));
    expect(result.current.inputAriaProps.role).toBe('combobox');
    expect(result.current.inputAriaProps['aria-expanded']).toBe(false);

    act(() => result.current.handleKeyDown(key('ArrowDown'), OPTIONS2, () => {}));
    expect(result.current.inputAriaProps['aria-expanded']).toBe(true);
    expect(result.current.inputAriaProps['aria-activedescendant']).toBe(result.current.optionId(0));
  });
});
