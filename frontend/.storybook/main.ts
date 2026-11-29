// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Component catalogue (Storybook) — see frontend/CATALOG.md.
 *
 * `@storybook/nextjs-vite` stands in for the Next runtime (next/link,
 * next/router, next/dynamic, next/head) and reads next.config.js, so the
 * primitives render exactly as the app ships them.
 * Nothing here touches `next build` or jest: the stories live in stories/,
 * outside src/ and outside tsconfig.json.
 */
import { fileURLToPath } from 'node:url';
import type { StorybookConfig } from '@storybook/nextjs-vite';
import type { Alias, AliasOptions } from 'vite';

const config: StorybookConfig = {
  stories: ['../stories/**/*.stories.tsx'],
  addons: ['@storybook/addon-a11y', '@storybook/addon-themes'],
  framework: { name: '@storybook/nextjs-vite', options: {} },
  core: { disableTelemetry: true, disableWhatsNewNotifications: true },
  viteFinal: (vite) => ({
    ...vite,
    resolve: {
      ...vite.resolve,
      alias: [
        // The dashboard shell signs the viewer in, polls the inbox and loads the
        // command palette — a whole platform. Shell-wrapped primitives (the
        // tabbed-page loading state) render inside a static stand-in instead.
        // An exact-specifier alias: it runs before the `@/` path resolution.
        {
          find: /^@\/components\/ui\/DashboardLayout$/,
          replacement: fileURLToPath(new URL('./mocks/DashboardLayout.tsx', import.meta.url)),
        },
        // tsconfig.json's `@/*` → `src/*`. The framework applies tsconfig paths
        // only to files that tsconfig includes, and the stories are deliberately
        // outside it (tsconfig.catalog.json), so the mapping is restated here.
        { find: /^@\//, replacement: fileURLToPath(new URL('../src/', import.meta.url)) },
        ...normalizeAliases(vite.resolve?.alias),
      ],
    },
  }),
};

/** Vite takes aliases as an array or a record; prepending needs the array form. */
function normalizeAliases(alias: AliasOptions | undefined): readonly Alias[] {
  if (!alias) return [];
  if (isAliasArray(alias)) return alias;
  return Object.entries(alias).map(([find, replacement]) => ({ find, replacement }));
}

function isAliasArray(alias: AliasOptions): alias is readonly Alias[] {
  return Array.isArray(alias);
}

export default config;
