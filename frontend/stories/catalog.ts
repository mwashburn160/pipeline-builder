// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Story-level globals shared across the catalogue. Spread one into a story to
 * pin it to a theme or a viewport, so the variant is always on screen (and in
 * the static build) rather than one toolbar click away.
 */

/** The app's dark theme: `.dark` on <html>, which flips every `--pb-*` token. */
export const DARK = { globals: { theme: 'dark' } };

/** A phone held upright (414×896), below Tailwind's `sm` breakpoint. */
export const MOBILE = { globals: { viewport: { value: 'mobile2', isRotated: false } } };

/** A phone in the dark theme. */
export const MOBILE_DARK = { globals: { ...MOBILE.globals, ...DARK.globals } };
