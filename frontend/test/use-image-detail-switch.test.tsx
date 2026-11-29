// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * useImageDetail: the detail belongs to the image it was read for. Switching to
 * another tag must not keep showing the previous tag's manifest while the new
 * one loads — nor next to the error when the new read fails.
 */

import { describe, it, expect, jest } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { act, renderHook, waitFor } from '@testing-library/react';

const getImageManifest = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    getImageManifest: (...a: unknown[]) => getImageManifest(...a),
    getImageBlob: jest.fn(),
  },
}));

import { useImageDetail } from '../src/hooks/useImageDetail';

const index = (digest: string) => ({
  data: { mediaType: 'application/vnd.oci.image.index.v1+json', digest, body: { manifests: [] } },
});

describe('useImageDetail on a tag switch', () => {
  it('drops the previous tag\'s detail while the next loads and when it fails', async () => {
    let fail: (e: Error) => void = () => undefined;
    getImageManifest.mockImplementation((_n: unknown, ref: unknown) => (ref === 'v1'
      ? Promise.resolve(index('sha256:v1'))
      : new Promise((_r, reject) => { fail = reject; })));
    const { result, rerender } = renderHook(({ ref }) => useImageDetail('acme/app', ref), { initialProps: { ref: 'v1' } });
    await waitFor(() => expect(result.current.kind?.manifest.digest).toBe('sha256:v1'));

    rerender({ ref: 'v2' });
    expect(result.current.loading).toBe(true);
    expect(result.current.kind).toBeNull();

    await act(async () => { fail(new Error('manifest unknown')); });
    expect(result.current.error?.message).toBe('manifest unknown');
    expect(result.current.kind).toBeNull();
  });
});
