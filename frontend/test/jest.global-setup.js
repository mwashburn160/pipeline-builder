// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Pin the time zone for the whole frontend jest run.
 *
 * Date rendering is the one thing these suites assert that depends on the
 * machine: `toLocaleDateString`, local-midnight parsing and "viewer zone"
 * formatting all read the process time zone. Developers run west of UTC and CI
 * runs in UTC, so a test written against one passed there and failed in the
 * other (report-review-period, report-fmt-date).
 *
 * It has to be set HERE: globalSetup runs in the parent process before jest
 * starts its workers, and the workers inherit the variable. Setting
 * `process.env.TZ` inside a test file does not work, because a worker's
 * `process.env` is a copy and Node never sees the change.
 *
 * America/Chicago (UTC-6/-5) is west of UTC on purpose: it is where an
 * off-by-one between a UTC instant and a calendar date actually shows, so a
 * date bug fails in CI too instead of hiding behind a zero offset.
 */
module.exports = async () => {
  process.env.TZ = 'America/Chicago';
};
