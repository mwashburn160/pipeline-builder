// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useState } from 'react';
import api from '@/lib/api';
import { IMAGE_MEDIA_TYPES, INDEX_MEDIA_TYPES } from '@/lib/registry-scan';
import type {
  RegistryManifestKind,
  RegistryImageConfig,
  RegistryPlatformRef,
} from '@/types';

/**
 * Fetch a manifest and dispatch on its mediaType:
 *  - **image**: also fetches the config blob so the summary tab can render
 *    created / os / arch / env / cmd / history.
 *  - **index**: parses the `manifests[]` array into platform refs so the UI
 *    can drill into a specific platform.
 *  - **unknown**: surfaces a reason; UI shows raw JSON only.
 *
 * Rapid switches between selected tags are safe — each `reference` change
 * triggers an AbortController that cancels in-flight requests for the
 * previous tag.
 */
export function useImageDetail(name: string | null, reference: string | null) {
  const [kind, setKind] = useState<RegistryManifestKind | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<Error | null>(null);

  useEffect(() => {
    if (!name || !reference) {
      setKind(null);
      setLoading(false);
      setError(null);
      return;
    }
    const ctrl = new AbortController();
    // The previous image's detail is not a placeholder for this one: shown while
    // this read loads (or beside its error), it describes the wrong tag.
    setKind(null);
    setLoading(true);
    setError(null);

    void (async () => {
      try {
        const manifestRes = await api.getImageManifest(name, reference);
        if (ctrl.signal.aborted) return;
        const manifest = manifestRes.data;
        if (!manifest) {
          setKind(null);
          setLoading(false);
          return;
        }

        if (INDEX_MEDIA_TYPES.has(manifest.mediaType)) {
          const body = manifest.body as { manifests?: RegistryPlatformRef[] };
          setKind({ kind: 'index', manifest, platforms: body.manifests ?? [] });
          setLoading(false);
          return;
        }

        if (IMAGE_MEDIA_TYPES.has(manifest.mediaType)) {
          const body = manifest.body as { config?: { digest?: string } };
          const configDigest = body.config?.digest;
          if (!configDigest) {
            // OCI v1 requires config.digest. The registry rejects manifests
            // that omit it on push, but a UI that's been pointed at an
            // external registry might still see one — degrade to 'unknown'
            // rather than silently faking an empty config.
            setKind({
              kind: 'unknown',
              manifest,
              reason: 'Manifest is missing config.digest (not OCI v1 compliant).',
            });
            setLoading(false);
            return;
          }
          try {
            const cfg = await api.getImageBlob(name, configDigest);
            if (ctrl.signal.aborted) return;
            setKind({ kind: 'image', manifest, config: cfg as RegistryImageConfig });
          } catch (blobErr) {
            // Blob fetch failed (too large / network error). Surface as
            // 'unknown' with a reason so the JSON viewer still works and
            // the operator understands why Summary is empty.
            if (ctrl.signal.aborted) return;
            setKind({
              kind: 'unknown',
              manifest,
              reason: `Config blob unavailable: ${blobErr instanceof Error ? blobErr.message : String(blobErr)}`,
            });
          }
          setLoading(false);
          return;
        }

        setKind({
          kind: 'unknown',
          manifest,
          reason: `Unrecognized media type: ${manifest.mediaType}`,
        });
        setLoading(false);
      } catch (err) {
        if (ctrl.signal.aborted) return;
        setError(err as Error);
        setLoading(false);
      }
    })();

    return () => ctrl.abort();
  }, [name, reference]);

  return { kind, loading, error };
}
