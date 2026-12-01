// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Whether clients reach the image registry over plain HTTP when
 * `IMAGE_REGISTRY_HTTP` is unset. The registry runs inside the cluster/host
 * network on every shipped target (behind the mesh's mTLS where there is one),
 * so plugin builds and the image-registry service both default to http — set
 * `IMAGE_REGISTRY_HTTP=false` for a registry served over TLS.
 */
export const DEFAULT_IMAGE_REGISTRY_HTTP = true;
