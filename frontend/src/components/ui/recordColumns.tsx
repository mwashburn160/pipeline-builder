// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { Column } from '@/components/ui/DataTable';
import { RelativeTime } from '@/components/ui/RelativeTime';

/** The record fields {@link recordColumns} shows. */
export interface RecordFields {
  createdBy?: string | null;
  createdAt?: string | Date | null;
  updatedAt?: string | Date | null;
  keywords?: string[] | null;
}

const MUTED = 'text-sm text-fg-muted';

/**
 * The hidden-by-default "Created by / Created / Updated / Keywords" columns a
 * resource table (pipelines, plugins) offers in its column picker.
 */
export function recordColumns<T extends RecordFields>(): Column<T>[] {
  return [
    { id: 'createdBy', header: 'Created by', hidden: true, cellClassName: MUTED, sortValue: (r) => r.createdBy, render: (r) => <>{r.createdBy}</> },
    { id: 'createdAt', header: 'Created', hidden: true, cellClassName: MUTED, sortValue: (r) => r.createdAt, render: (r) => <RelativeTime value={r.createdAt} /> },
    { id: 'updatedAt', header: 'Updated', hidden: true, cellClassName: MUTED, sortValue: (r) => r.updatedAt, render: (r) => <RelativeTime value={r.updatedAt} /> },
    { id: 'keywords', header: 'Keywords', hidden: true, cellClassName: MUTED, render: (r) => <>{(r.keywords ?? []).join(', ')}</> },
  ];
}
