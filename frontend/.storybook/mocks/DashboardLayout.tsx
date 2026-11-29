// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Catalogue stand-in for `@/components/ui/DashboardLayout` (aliased in
 * .storybook/main.ts). The real shell signs the viewer in, polls the inbox and
 * mounts the global overlays; this keeps only the part a page body sits in —
 * the header (title, subtitle, actions) and the content column — so a
 * shell-wrapped primitive renders without a platform behind it.
 */
import type { ComponentProps } from 'react';
import type { DashboardLayout as RealDashboardLayout } from '../../src/components/ui/DashboardLayout';

type DashboardLayoutProps = ComponentProps<typeof RealDashboardLayout>;

const maxWidthClasses = { '3xl': 'max-w-3xl', '4xl': 'max-w-4xl', '7xl': 'max-w-7xl' } as const;

export function DashboardLayout({ title, titleExtra, subtitle, actions, maxWidth = '7xl', mainClassName = '', children }: DashboardLayoutProps) {
  return (
    <main className={`mx-auto w-full ${maxWidthClasses[maxWidth]} px-4 sm:px-6 lg:px-8 py-6 ${mainClassName}`}>
      <div className="mb-6 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h1 className="h1">{title || 'Page title'}</h1>
            {titleExtra}
          </div>
          {subtitle && <p className="mt-1 text-sm text-fg-muted">{subtitle}</p>}
        </div>
        {actions && <div className="flex items-center gap-2">{actions}</div>}
      </div>
      {children}
    </main>
  );
}
