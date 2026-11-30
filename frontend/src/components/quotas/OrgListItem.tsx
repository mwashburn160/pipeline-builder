// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { QUOTA_HEALTH, type QuotaHealthLevel } from '@/lib/quota-helpers';

/**
 * Sidebar list item for an organization, with a health-color indicator dot.
 * @param org - Organization identity (id, name, slug).
 * @param selected - Whether this org is currently selected.
 * @param health - The org's quota verdict; unset until its quotas have loaded.
 * @param onClick - Callback when the item is clicked.
 */
export function OrgListItem({
  org,
  selected,
  health,
  onClick,
}: {
  org: { id: string; name: string; slug?: string };
  selected: boolean;
  health?: QuotaHealthLevel;
  onClick: () => void;
}) {
  const entry = health ? QUOTA_HEALTH[health] : undefined;
  const healthLabel = entry?.label ?? 'Quota health not loaded yet';
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={selected ? 'true' : undefined}
      className={`flex items-center gap-3 w-full text-left px-4 py-3 border-l-2 transition-colors ${
        selected
          ? 'bg-info-bg border-brand'
          : 'border-transparent hover:bg-surface-muted'
      }`}
    >
      <span
        className={`w-2 h-2 rounded-full flex-shrink-0 ${entry?.dot ?? 'bg-gray-300 dark:bg-gray-600'}`}
        title={healthLabel}
        aria-hidden="true"
      />
      <span className="sr-only">{healthLabel}:</span>
      <div className="min-w-0 flex-1">
        <div
          title={org.name}
          className={`text-sm truncate ${selected ? 'font-semibold text-fg' : 'text-fg-muted'}`}
        >
          {org.name}
        </div>
        {org.slug && <div className="text-xs text-fg-subtle font-mono truncate">{org.slug}</div>}
      </div>
    </button>
  );
}
