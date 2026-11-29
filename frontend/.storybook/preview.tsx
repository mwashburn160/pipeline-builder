// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { Preview } from '@storybook/nextjs-vite';
import { withThemeByClassName } from '@storybook/addon-themes';
import { ToastProvider } from '../src/components/ui/Toast';
import '../src/styles/globals.css';

/**
 * Every story renders against static props and mocks. A component that reaches
 * for the network anyway (an error report, a profile read nobody stubbed) gets
 * a rejected request instead of a call to a real platform — the same thing the
 * app shows when it is offline, so the story still renders its failure state.
 */
function blockNetwork(): () => void {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (input) => {
    const url = input instanceof Request ? input.url : String(input);
    return Promise.reject(new TypeError(`The component catalogue does not call APIs (blocked: ${url})`));
  };
  return () => { globalThis.fetch = realFetch; };
}

const preview: Preview = {
  parameters: {
    layout: 'padded',
    // The page background is the app's `--pb-bg` canvas token (globals.css), so
    // the theme toggle — not Storybook's backgrounds tool — decides it.
    backgrounds: { disable: true },
    controls: { matchers: { color: /(background|color)$/i, date: /Date$/i } },
    // axe runs on every story (the Accessibility panel). `error` makes a
    // violation fail a story under `storybook test`/the vitest addon as well.
    a11y: { test: 'error' },
  },
  decorators: [
    // Dark mode in the app is the `.dark` class on <html> (useDarkMode); every
    // `--pb-*` token re-resolves under it. The toolbar's theme switch, and a
    // story's `globals: { theme: 'dark' }`, set exactly that.
    withThemeByClassName({ themes: { light: '', dark: 'dark' }, defaultTheme: 'light', parentSelector: 'html' }),
    (Story) => (
      <ToastProvider>
        <Story />
      </ToastProvider>
    ),
  ],
  beforeEach: blockNetwork,
};

export default preview;
