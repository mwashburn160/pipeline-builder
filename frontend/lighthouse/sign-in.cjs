// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * LHCI `puppeteerScript`: runs once before each URL's runs, in the browser
 * Lighthouse then audits. The sign-in page (`/`) is scored signed out; every
 * other page as the returning, signed-in owner, the way e2e's `signedInPage`
 * starts one: the session marker is set and the (stub) refresh cookie is
 * present. Both live on the origin, so they hold for every run of the URL:
 * Lighthouse's own storage reset clears the HTTP cache and service workers,
 * not cookies or localStorage, so each run is still a cold load.
 *
 * Set from robots.txt, a plain-text response of the same origin, so the app
 * itself never loads (or warms the cache) outside a measured run.
 */

const { SESSION_COOKIE, SESSION_MARKER } = require('./session.cjs');

/** @param {import('puppeteer-core').Browser} browser @param {{ url: string }} context */
module.exports = async (browser, { url }) => {
  const signedIn = new URL(url).pathname !== '/';
  const page = await browser.newPage();
  try {
    await page.goto(new URL('/robots.txt', url).href);
    await page.evaluate((cookie, marker, on) => {
      if (on) {
        localStorage.setItem(marker, '1');
        document.cookie = `${cookie}=1; path=/; SameSite=Lax`;
      } else {
        localStorage.removeItem(marker);
        document.cookie = `${cookie}=; path=/; max-age=0`;
      }
    }, SESSION_COOKIE, SESSION_MARKER, signedIn);
  } finally {
    await page.close();
  }
};
