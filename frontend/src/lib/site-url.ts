// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Runtime absolute base URL for social-card (Open Graph / Twitter) assets.
 *
 * The value is `serverConfig.siteUrl` (`APP_SITE_URL`, see `lib/config.ts`) — a
 * plain runtime env, NOT `NEXT_PUBLIC_*`, because the frontend ships as a single
 * shared image across environments, so the public origin can't be baked at
 * build time. OG requires an ABSOLUTE image URL, and the tags must be
 * server-rendered to be seen by scrapers, so pages expose the value via
 * {@link siteUrlServerSideProps}.
 */
import { serverConfig } from '@/lib/config';

/** Prop injected into pages that render social cards. */
export interface WithSiteUrl {
  siteUrl: string;
}

/**
 * Reusable `getServerSideProps` that injects the resolved site URL as a prop.
 * Forcing SSR (over static optimization) is deliberate: it's what lets the OG
 * tags carry the per-deployment absolute URL AND land in the server-rendered
 * HTML that social scrapers read.
 */
export async function siteUrlServerSideProps(): Promise<{ props: WithSiteUrl }> {
  return { props: { siteUrl: serverConfig.siteUrl } };
}
