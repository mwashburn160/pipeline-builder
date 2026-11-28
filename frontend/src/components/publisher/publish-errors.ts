// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { ApiError } from '@/lib/api/errors';
import { formatError } from '@/lib/constants';
import type { PublishGate } from '@/types/ecosystem';

/** A submit failure in words the publisher can act on (contract error codes). */
export function describePublishError(err: unknown): { message: string; gates?: PublishGate[] } {
  if (err instanceof ApiError) {
    switch (err.code) {
      case 'PUBLISH_GATE_FAILED':
        return {
          message: 'Some publishing checks failed. Fix them and submit again.',
          gates: Array.isArray(err.details?.gates) ? err.details.gates as PublishGate[] : undefined,
        };
      case 'QUOTA_EXCEEDED':
        // The server's sentence names the quota, the reset date and the upgrade
        // page; retiring a listing is the one remedy specific to this form.
        return { message: `${err.message} You can also retire a listing first.` };
      case 'PUBLISHER_REQUIRED':
        return { message: 'Create your publisher profile first (Profile tab).' };
      case 'PUBLISHER_TERMS_REQUIRED':
        return { message: 'Accept the current publisher terms first (Profile tab).' };
      case 'PUBLISHER_ROOT_ORG_REQUIRED':
        return { message: 'Publishing happens from your root organization, not a team.' };
      case 'PUBLISHER_SUSPENDED':
        return { message: 'Your publisher is suspended; new requests are refused.' };
      case 'PLUGIN_PUBLISHING_DISABLED':
        return { message: 'Publishing to the ecosystem is turned off on this instance.' };
      case 'DUPLICATE_ENTRY':
        return { message: err.message || 'An open request of this kind already exists.' };
      default:
        break;
    }
  }
  return { message: formatError(err, 'The request could not be submitted') };
}
