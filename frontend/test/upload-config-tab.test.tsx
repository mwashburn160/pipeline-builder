// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * UploadConfigTab: the description / keywords of a wrapper-format config are
 * read from the config being submitted — never left over from an earlier one.
 */

import { describe, it, expect, jest } from '@jest/globals';
import { createRef } from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react';

jest.mock('@/hooks/usePipelineIdentity', () => ({
  __esModule: true,
  usePipelineIdentity: () => ({ organization: 'acme', loading: false, error: null }),
}));

import UploadConfigTab, { type UploadConfigTabRef } from '@/components/pipeline/UploadConfigTab';

const SYNTH = { source: { type: 'github', options: { repo: 'acme/web' } }, plugin: { name: 'cdk-synth' } };

describe('UploadConfigTab', () => {
  it('a later config without description/keywords does not inherit the earlier config\'s', async () => {
    const ref = createRef<UploadConfigTabRef>();
    render(<UploadConfigTab ref={ref} />);
    const box = screen.getByLabelText('Pipeline Props (JSON)');
    fireEvent.change(box, { target: { value: JSON.stringify({ props: { project: 'web', synth: SYNTH }, description: 'old', keywords: ['a', 'b'] }) } });
    await act(async () => { await ref.current!.getProps(); });
    expect(ref.current!.getDescription()).toBe('old');
    expect(ref.current!.getKeywords()).toBe('a, b');

    fireEvent.change(box, { target: { value: JSON.stringify({ project: 'api', synth: SYNTH }) } });
    let props: unknown;
    await act(async () => { props = await ref.current!.getProps(); });
    expect(props).toMatchObject({ project: 'api', organization: 'acme' });
    expect(ref.current!.getDescription()).toBe('');
    expect(ref.current!.getKeywords()).toBe('');
  });

  it('the project is sent trimmed, as it was validated', async () => {
    const ref = createRef<UploadConfigTabRef>();
    render(<UploadConfigTab ref={ref} />);
    fireEvent.change(screen.getByLabelText('Pipeline Props (JSON)'), { target: { value: JSON.stringify({ project: ' web ', synth: SYNTH }) } });
    let props: unknown;
    await act(async () => { props = await ref.current!.getProps(); });
    expect(props).toMatchObject({ project: 'web' });
  });

  it('the file picker is reachable by keyboard (not display:none) and labelled', () => {
    render(<UploadConfigTab />);
    const input = screen.getByLabelText(/Click to upload props\.json/);
    expect(input).toHaveAttribute('type', 'file');
    expect(input).not.toHaveClass('hidden');
  });
});
