// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * How a Lighthouse page is signed in against the stub platform
 * (stub-server.ts): the cookie standing in for the platform's refresh cookie,
 * and the app's own session marker, which makes it trade that cookie for a
 * token on boot (src/lib/api/client/session.ts).
 */

/** Present (`=1`): the stub answers as the signed-in owner. */
exports.SESSION_COOKIE = 'pb-lhci-session';
/** The app's localStorage marker that a session exists. */
exports.SESSION_MARKER = 'pb.session';
