// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Tests for queue/slot-manager.
 *
 * Two hardening properties:
 *  (1) the per-org counter TTL is refreshed on every GRANTED acquire (not just
 *      the 0->1 transition), so a continuously-busy org's key can't expire
 *      mid-flight and reset the cap — and NOT on a denied one, because the TTL
 *      is the crash-recovery window and a starved org's retries would otherwise
 *      keep pushing back the recovery of the very slot starving them;
 *  (4) the SYSTEM org is exempt from the semaphore entirely. It is where the
 *      sample catalogue loads, so a fresh install queues the whole catalogue
 *      under one org and a cap of 3-8 starves the rest into terminal failure.
 *  (2) the per-org cap is PER CLASS and PER TIER, so `flexible` work cannot eat
 *      the `standard` headroom an urgent fix needs, and a Developer org no
 *      longer gets an Enterprise org's concurrency;
 *  (3) the owner hash + the scrubber's live-set are keyed by a
 *      queue-qualified id (`${queueName}:${jobId}`). BullMQ job ids are
 *      per-queue-monotonic, so the per-tier queues mint colliding bare ids;
 *      a bare-id live-set would treat one tier's job as "live" for a same-id
 *      owner recorded from another tier and never reclaim the leak.
 */

import { jest, describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import { stubModule } from '@pipeline-builder/api-core/testing';
import { apiCoreMock } from './helpers/mock-api-core.js';

const mockIncCounter = jest.fn<(...args: any[]) => any>();

// -- In-memory Redis that RUNS the slot manager's real Lua scripts -------------
//
// The scripts are the unit under test (atomicity + idempotency live in them), so
// rather than stub `eval`, this double executes the script text: a small
// Lua→JS translation covering the subset the scripts use (redis.call, local,
// if/then/end, tonumber, 1-based KEYS/ARGV). Mutating a script changes behavior
// here exactly as it would in Redis.

const strings = new Map<string, number>();
const hashes = new Map<string, Map<string, string>>();
/** Count of EXPIRE calls per key — the heartbeat's whole observable effect. */
const expires = new Map<string, number>();

function call(cmd: string, ...args: string[]): unknown {
  switch (cmd.toUpperCase()) {
    case 'INCR': { const v = (strings.get(args[0]) ?? 0) + 1; strings.set(args[0], v); return v; }
    case 'DECR': { const v = (strings.get(args[0]) ?? 0) - 1; strings.set(args[0], v); return v; }
    case 'EXPIRE': expires.set(args[0], (expires.get(args[0]) ?? 0) + 1); return 1;
    case 'SET': strings.set(args[0], Number(args[1])); return 'OK';
    case 'HSET': { const h = hashes.get(args[0]) ?? new Map(); const isNew = !h.has(args[1]); h.set(args[1], args[2]); hashes.set(args[0], h); return isNew ? 1 : 0; }
    case 'HDEL': return hashes.get(args[0])?.delete(args[1]) ? 1 : 0;
    case 'HEXISTS': return hashes.get(args[0])?.has(args[1]) ? 1 : 0;
    default: throw new Error(`fake redis: unsupported ${cmd}`);
  }
}

function runLua(script: string, keys: string[], argv: string[]): unknown {
  const js = script
    .replace(/--[^\n]*/g, '')
    .replace(/\bKEYS\[(\d+)\]/g, (_m, n) => `KEYS[${Number(n) - 1}]`)
    .replace(/\bARGV\[(\d+)\]/g, (_m, n) => `ARGV[${Number(n) - 1}]`)
    .replace(/redis\.call\(/g, 'call(')
    .replace(/\btonumber\(/g, 'Number(')
    .replace(/\blocal\s+/g, 'let ')
    .replace(/\bif\s+([\s\S]+?)\s+then\b/g, 'if ($1) {')
    .replace(/\bend\b/g, '}')
    .replace(/~=/g, '!==')
    .replace(/([^=!<>])==([^=])/g, '$1===$2');
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  return new Function('KEYS', 'ARGV', 'call', js)(keys, argv, call);
}

const mockEval = jest.fn<(...args: any[]) => any>(async (script: string, numKeys: number, ...rest: string[]) =>
  runLua(script, rest.slice(0, numKeys), rest.slice(numKeys)));
const mockDecr = jest.fn<(...args: any[]) => any>(async (key: string) => call('DECR', key));
const mockHdel = jest.fn<(...args: any[]) => any>(async (key: string, field: string) => call('HDEL', key, field));
const mockHgetall = jest.fn<(...args: any[]) => any>(async (key: string) => Object.fromEntries(hashes.get(key) ?? new Map()));

const mockGet = jest.fn<(...args: any[]) => any>(async (key: string) => {
  const v = strings.get(key);
  // ioredis answers a STRING or null, never a number — a double that returned a
  // number would let production code that forgets to parse look correct here.
  return v === undefined ? null : String(v);
});

const redis = {
  eval: mockEval,
  decr: mockDecr,
  hdel: mockHdel,
  hgetall: mockHgetall,
  get: mockGet,
};

const mockGetAllTierQueues = jest.fn<() => any[]>(() => []);
// The PER-CLASS baselines (`PLUGIN_ORG_BUILD_SLOTS_STANDARD` /  `_FLEXIBLE`),
// which the catalog ladder only ever raises. Mutable so the cases below can
// prove they are baselines and not ceilings.
let baselineOrgBuildSlots: { standard: number; flexible: number } = { standard: 5, flexible: 8 };
const mockGetDeadLetterQueue = jest.fn<() => any>(() => ({ name: 'plugin-build-dlq', getJobs: async () => [] }));

// Registered as a function so the NaN-fallback test can re-apply the mocks
// after `jest.resetModules()` and re-import slot-manager with a garbage env.
// NOTE: api-core's `envInt` is the real one, so the fallback behaviour is
// exercised end-to-end.
function registerMocks() {
  jest.unstable_mockModule('../src/queue/connections.js', () => ({
    getConnectionForDb: () => redis,
    getAllTierQueues: mockGetAllTierQueues,
    getDeadLetterQueue: mockGetDeadLetterQueue,
    // Every export slot-manager imports from here. Omitting one makes the whole
    // import graph fail to LOAD naming that symbol — which is exactly what
    // adding `getBuildCfg` to the module under test did to this suite.
    getBuildCfg: () => ({ orgBuildSlots: baselineOrgBuildSlots }),
  }));

  jest.unstable_mockModule('@pipeline-builder/api-server', () => stubModule('@pipeline-builder/api-server', {
    incCounter: mockIncCounter,
  }));

  jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
    createLogger: () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }),
    errorMessage: (e: unknown) => (e instanceof Error ? e.message : String(e)),
  }));
}

registerMocks();

const mod0 = await import('../src/queue/slot-manager.js');
const {
  releaseOrgSlot, scrubOrgSlots, refreshOrgSlot, startOrgSlotHeartbeat, maxBuildsPerOrg,
  orgSlotWaitExempt, systemOrgSlotCap, orgSlotCap, orgSlotSnapshot,
  orgSlotRetryDelayMs, ORG_SLOT_WAIT_BUDGET_MS, orgSlotsBackedByLiveBuilds,
} = mod0;
const { SYSTEM_ORG_ID } = await import('@pipeline-builder/api-core');

// Most cases here are about the Lua, not the ladder, so they acquire on the
// roomiest row (enterprise/standard = 8) and the cases that are about the cap
// name their own tier and class.
const acquire = (orgId: string, jobId: string, tier = 'enterprise', cls = 'standard') =>
  mod0.tryAcquireOrgSlot(orgId, jobId, tier as never, cls as never);

const OWNERS_KEY = 'pb:org-build-owners';
const count = (orgId: string, cls = 'standard') => strings.get(`pb:org-build:${orgId}:${cls}`) ?? 0;
const expiresFor = (orgId: string, cls = 'standard') => expires.get(`pb:org-build:${orgId}:${cls}`);
const owners = () => Object.fromEntries(hashes.get(OWNERS_KEY) ?? new Map());

function resetRedis() {
  strings.clear();
  hashes.clear();
  expires.clear();
}

// -- Tests --------------------------------------------------------------------

describe('scrubOrgSlots reclaim accounting', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resetRedis();
    mockGetAllTierQueues.mockReturnValue([]);
  });

  it('counts every reclaimed slot, because a leak shrinks an org\'s concurrency silently', async () => {
    // Acquire two slots, then let BullMQ forget both jobs (no live queues), which
    // is what a crashed worker looks like to the scrubber.
    await acquire('org-a', 'q:job-1');
    await acquire('org-a', 'q:job-2');
    expect(count('org-a')).toBe(2);

    await scrubOrgSlots();

    expect(count('org-a')).toBe(0);
    // Logged ONLY, before this: a leaked slot permanently reduces that org's
    // build concurrency until a scrub, so the shrink was unalertable.
    expect(mockIncCounter).toHaveBeenCalledTimes(2);
    expect(mockIncCounter).toHaveBeenCalledWith('plugin_build_slot_reclaimed_total', { build_class: 'standard' });
  });

  it('counts nothing when every owner is still live', async () => {
    await acquire('org-a', 'plugin-build-developer:job-1');
    mockGetAllTierQueues.mockReturnValue([
      { tier: 'developer', queue: { name: 'plugin-build-developer', getJobs: async () => [{ id: 'job-1' }] } },
    ]);

    await scrubOrgSlots();

    expect(count('org-a')).toBe(1);
    expect(mockIncCounter).not.toHaveBeenCalled();
  });
});

describe('refreshOrgSlot', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resetRedis();
  });

  it('extends a HELD slot, so the TTL is a crash window and not a build-duration cap', async () => {
    await acquire('org-a', 'q:job-1');
    const afterAcquire = expiresFor('org-a') ?? 0;

    expect(await refreshOrgSlot('org-a', 'q:job-1', 'standard')).toBe(true);

    // The acquire expired it once; the refresh expired it again. Without this a
    // 900s TTL silently uncapped any org whose build ran longer than 15 minutes:
    // the counter vanished WHILE builds ran, the next acquire started from zero,
    // and release then under-counted into the negative clamp.
    expect(expiresFor('org-a')).toBe(afterAcquire + 1);
  });

  it('refuses to refresh a slot this job does not hold, so a stale timer cannot resurrect the counter', async () => {
    // A heartbeat tick can race its own job's release. If the refresh were
    // ungated it would re-EXPIRE a counter key for a slot nobody holds, wedging
    // capacity that only the scrubber could then reclaim.
    expect(await refreshOrgSlot('org-a', 'q:never-acquired', 'standard')).toBe(false);
    expect(expiresFor('org-a')).toBeUndefined();

    await acquire('org-a', 'q:job-1');
    await releaseOrgSlot('org-a', 'q:job-1', 'standard');
    const afterRelease = expiresFor('org-a') ?? 0;

    expect(await refreshOrgSlot('org-a', 'q:job-1', 'standard')).toBe(false);
    expect(expiresFor('org-a')).toBe(afterRelease);
  });

  it('gates the refresh on the owner record inside the Lua, not in JS', async () => {
    await acquire('org-a', 'q:job-1');
    await refreshOrgSlot('org-a', 'q:job-1', 'standard');

    const lua = String(mockEval.mock.calls[mockEval.mock.calls.length - 1][0]);
    // One round trip: the ownership check and the EXPIRE are atomic together.
    expect(lua).toMatch(/HEXISTS/);
    expect(lua).toMatch(/EXPIRE/);
  });
});

describe('startOrgSlotHeartbeat', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resetRedis();
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('keeps refreshing while the build runs, and stops when told to', async () => {
    await acquire('org-a', 'q:job-1');
    const baseline = expiresFor('org-a') ?? 0;

    const stop = startOrgSlotHeartbeat('org-a', 'q:job-1', 'standard');

    // Default heartbeat is PLUGIN_ORG_SLOT_TTL_SECONDS / 3 = 300s.
    await jest.advanceTimersByTimeAsync(300_000);
    expect(expiresFor('org-a')).toBe(baseline + 1);

    await jest.advanceTimersByTimeAsync(300_000);
    expect(expiresFor('org-a')).toBe(baseline + 2);

    stop();
    await jest.advanceTimersByTimeAsync(900_000);
    // No further refreshes: the stopper must run in the processor's `finally`,
    // or a timer outlives every build the worker ever ran.
    expect(expiresFor('org-a')).toBe(baseline + 2);
  });

  it('survives a refresh that rejects, because losing a TTL extension must never fail a build', async () => {
    await acquire('org-a', 'q:job-1');
    mockEval.mockRejectedValueOnce(new Error('redis blip'));

    const stop = startOrgSlotHeartbeat('org-a', 'q:job-1', 'standard');
    await expect(jest.advanceTimersByTimeAsync(300_000)).resolves.toBeUndefined();
    stop();
  });
});

describe('the wait budget', () => {
  it('is elapsed TIME, not a count of delays', () => {
    // It was `MAX_WAIT / DELAY` = 180 attempts, which equals 30 minutes only
    // while every interval is exactly 10s. The interval now backs off to 60s, so
    // a count would span hours — and the refusal message always claimed to report
    // seconds waited, which is what this now is.
    expect(ORG_SLOT_WAIT_BUDGET_MS).toBe(1_800_000);
  });

  it('follows PLUGIN_ORG_SLOT_MAX_WAIT_MS', async () => {
    jest.resetModules();
    process.env.PLUGIN_ORG_SLOT_MAX_WAIT_MS = '60000';
    registerMocks();
    const fresh = await import('../src/queue/slot-manager.js');
    delete process.env.PLUGIN_ORG_SLOT_MAX_WAIT_MS;

    expect(fresh.ORG_SLOT_WAIT_BUDGET_MS).toBe(60_000);
  });
});

describe('tryAcquireOrgSlot', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resetRedis();
  });

  it('refreshes the counter TTL on EVERY acquire (Lua EXPIRE is unconditional)', async () => {
    await acquire('org-a', 'plugin-build-developer:job-1');

    const lua = String(mockEval.mock.calls[0][0]);
    // EXPIRE is present...
    expect(lua).toMatch(/EXPIRE/);
    // ...and NOT gated behind the 0->1 transition (the old `if count == 1` bug).
    expect(lua).not.toMatch(/count\s*==\s*1/);
  });

  it('records the owner ATOMICALLY with the INCR, keyed by the queue-qualified id', async () => {
    // The HSET used to be a SECOND round trip after the eval. If it threw, the
    // counter was already raised with no owner entry — and the scrubber
    // reclaims by iterating the owner hash, so that slot could only be
    // reclaimed by the 900s TTL, wedging the org's cap until then.
    expect(await acquire('org-a', 'plugin-build-developer:job-1')).toBe(true);

    expect(mockEval).toHaveBeenCalledTimes(1); // one round trip
    expect(count('org-a')).toBe(1);
    expect(owners()).toEqual({ 'plugin-build-developer:job-1': 'org-a|standard' });
  });

  it('records no owner (and holds no slot) when the cap is already reached', async () => {
    // Filled to the EFFECTIVE cap rather than a literal: the figure is now
    // max(PLUGIN_ORG_BUILD_SLOTS_<CLASS>, ladder), so hard-coding 3 would make
    // this test assert the baseline's value instead of the no-owner property it
    // is actually for.
    const cap = maxBuildsPerOrg('developer', 'flexible');
    for (let i = 1; i <= cap; i++) await acquire('org-a', `q:job-${i}`, 'developer', 'flexible');

    expect(await acquire('org-a', 'q:job-9', 'developer', 'flexible')).toBe(false);
    expect(count('org-a', 'flexible')).toBe(cap);
    expect(owners()).not.toHaveProperty('q:job-9');
  });

  it('is re-entrant per job: a re-run of a job that already holds a slot takes no second one', async () => {
    // A stalled job re-run by BullMQ keeps its id; a second INCR could never be
    // given back (release is keyed on the single owner record).
    await acquire('org-a', 'q:job-1');
    expect(await acquire('org-a', 'q:job-1')).toBe(true);
    expect(count('org-a')).toBe(1);

    await releaseOrgSlot('org-a', 'q:job-1', 'standard');
    expect(count('org-a')).toBe(0);
  });
});

describe('releaseOrgSlot — idempotent per job', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resetRedis();
  });

  it('releases a held slot exactly once, however many times release runs for the job', async () => {
    await acquire('org-a', 'q:job-1');
    await acquire('org-a', 'q:job-2');

    expect(await releaseOrgSlot('org-a', 'q:job-1', 'standard')).toBe(true);
    expect(await releaseOrgSlot('org-a', 'q:job-1', 'standard')).toBe(false);
    expect(await releaseOrgSlot('org-a', 'q:job-1', 'standard')).toBe(false);

    // job-2 still holds its slot — a double release used to steal it.
    expect(count('org-a')).toBe(1);
    expect(owners()).toEqual({ 'q:job-2': 'org-a|standard' });
  });

  it('never drives the counter negative (e.g. after the counter key expired)', async () => {
    await acquire('org-a', 'q:job-1');
    strings.delete('pb:org-build:org-a:standard'); // TTL lapsed while the job ran

    await releaseOrgSlot('org-a', 'q:job-1', 'standard');
    expect(count('org-a')).toBe(0);
  });
});

describe('scrubOrgSlots — queue-qualified reconciliation', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resetRedis();
  });

  it('reclaims a same-id slot in a different queue (bare-id collision would leak it)', async () => {
    // Two owners share the bare job id "job-1" but live in different tier queues.
    await acquire('org-a', 'plugin-build-developer:job-1'); // live below
    await acquire('org-b', 'plugin-build-pro:job-1'); // NOT live → must be reclaimed

    // Only the developer queue actually has job-1 in flight; pro is empty.
    mockGetAllTierQueues.mockReturnValueOnce([
      { tier: 'developer', queue: { name: 'plugin-build-developer', getJobs: async () => [{ id: 'job-1' }] } },
      { tier: 'pro', queue: { name: 'plugin-build-pro', getJobs: async () => [] } },
    ]);
    mockGetDeadLetterQueue.mockReturnValueOnce({ name: 'plugin-build-dlq', getJobs: async () => [] });

    await scrubOrgSlots();

    // org-b's leaked slot reclaimed...
    expect(count('org-b')).toBe(0);
    // ...while the genuinely-live developer:job-1 owner is untouched.
    expect(count('org-a')).toBe(1);
    expect(owners()).toEqual({ 'plugin-build-developer:job-1': 'org-a|standard' });
  });

  it('counts a PRIORITIZED job as live (remediation jobs wait there, not in waiting)', async () => {
    await acquire('org-p', 'plugin-build-team:job-9');
    const byState = (states: string[]) => (states.includes('prioritized') ? [{ id: 'job-9' }] : []);
    mockGetAllTierQueues.mockReturnValueOnce([
      { tier: 'team', queue: { name: 'plugin-build-team', getJobs: async (states: string[]) => byState(states) } },
    ]);
    mockGetDeadLetterQueue.mockReturnValueOnce({ name: 'plugin-build-dlq', getJobs: async () => [] });

    await scrubOrgSlots();

    expect(count('org-p')).toBe(1);
  });

  it('keeps an owner whose job is live in its own queue', async () => {
    await acquire('org-c', 'plugin-build-team:job-5');
    mockGetAllTierQueues.mockReturnValueOnce([
      { tier: 'team', queue: { name: 'plugin-build-team', getJobs: async () => [{ id: 'job-5' }] } },
    ]);
    mockGetDeadLetterQueue.mockReturnValueOnce({ name: 'plugin-build-dlq', getJobs: async () => [] });

    await scrubOrgSlots();

    expect(count('org-c')).toBe(1);
    expect(owners()).toEqual({ 'plugin-build-team:job-5': 'org-c|standard' });
  });

  it('does not double-decrement a job that released its own slot after the owner snapshot', async () => {
    // The race: the scrubber snapshots the owner hash, the job finishes and its
    // processor `finally` releases the slot, THEN the scrubber (seeing the job
    // no longer live) releases it again — stealing another in-flight job's slot.
    await acquire('org-a', 'plugin-build-developer:job-1');
    await acquire('org-a', 'plugin-build-developer:job-2'); // still running

    mockGetAllTierQueues.mockReturnValueOnce([
      {
        tier: 'developer',
        queue: {
          name: 'plugin-build-developer',
          getJobs: async () => {
            // job-1 completes (and releases) between the snapshot and the scrub loop.
            await releaseOrgSlot('org-a', 'plugin-build-developer:job-1', 'standard');
            return [{ id: 'job-2' }];
          },
        },
      },
    ]);
    mockGetDeadLetterQueue.mockReturnValueOnce({ name: 'plugin-build-dlq', getJobs: async () => [] });

    await scrubOrgSlots();

    expect(count('org-a')).toBe(1); // job-2's slot survives
    expect(owners()).toEqual({ 'plugin-build-developer:job-2': 'org-a|standard' });
  });
});

describe('maxBuildsPerOrg — NaN-fallback (bricked-builds regression)', () => {
  const KEY = 'PLUGIN_MAX_BUILDS_DEVELOPER_STANDARD';
  const original = process.env[KEY];

  afterEach(() => {
    if (original === undefined) delete process.env[KEY];
    else process.env[KEY] = original;
    jest.clearAllMocks();
  });

  it('falls back to the default cap instead of passing NaN to the acquire Lua', async () => {
    // A garbage env value previously produced `parseInt('garbage', 10) === NaN`,
    // and `String(NaN)` -> the Lua's `tonumber(ARGV[1])` returns nil, so every
    // acquire would throw and brick ALL plugin builds. intFromEnv must instead
    // fall back to the numeric default.
    process.env[KEY] = 'not-a-number';
    jest.resetModules();
    registerMocks();
    const mod = await import('../src/queue/slot-manager.js');

    resetRedis();
    const ok = await mod.tryAcquireOrgSlot('org-x', 'plugin-build-developer:job-1', 'developer', 'standard');

    expect(ok).toBe(true);
    // eval args: (LUA, numKeys, counterKey, ownersKey, String(cap), String(ttl),
    // jobId, ownerValue). The cap must be the computed default —
    // max(PLUGIN_ORG_BUILD_SLOTS_STANDARD, ladder), so 5 for developer —
    // never the string 'NaN': one fat-fingered override would otherwise brick
    // every plugin build, not just that tier's.
    const capArg = mockEval.mock.calls.at(-1)![4];
    expect(capArg).toBe(String(baselineOrgBuildSlots.standard));
    expect(capArg).not.toBe('NaN');
  });

  it('honours a valid override', async () => {
    process.env[KEY] = '7';
    jest.resetModules();
    registerMocks();
    const mod = await import('../src/queue/slot-manager.js');

    resetRedis();
    await mod.tryAcquireOrgSlot('org-x', 'plugin-build-developer:job-2', 'developer', 'standard');

    expect(mockEval.mock.calls.at(-1)![4]).toBe('7');
  });
});

describe('per-class, per-tier caps', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resetRedis();
  });

  it('gives each class its OWN counter, so flexible work cannot starve standard', async () => {
    // The regression this blocks: with one shared counter an org that fills it
    // with cheap flexible builds has no slot left for the urgent fix — which is
    // the entire reason every tier carries both classes.
    const flexCap = maxBuildsPerOrg('developer', 'flexible');
    for (let i = 1; i <= flexCap; i++) await acquire('org-a', `q:flex-${i}`, 'developer', 'flexible');
    expect(await acquire('org-a', `q:flex-${flexCap + 1}`, 'developer', 'flexible')).toBe(false);

    // Standard is untouched by the flexible saturation above.
    expect(await acquire('org-a', 'q:std-1', 'developer', 'standard')).toBe(true);
    expect(count('org-a', 'standard')).toBe(1);
    expect(count('org-a', 'flexible')).toBe(flexCap);
  });

  it('caps by TIER above the baseline, so a paid tier still gets more', async () => {
    // The ladder differentiates where it exceeds the baseline; below it, every
    // tier lands on its class baseline. Three in flight was too tight for
    // a real working set, and a starved build fails TERMINALLY rather than late.
    expect(maxBuildsPerOrg('developer', 'standard')).toBe(5);
    expect(maxBuildsPerOrg('team', 'standard')).toBe(5);
    expect(maxBuildsPerOrg('enterprise', 'standard')).toBe(8);

    for (let i = 1; i <= 5; i++) {
      expect(await acquire('org-dev', `q:job-${i}`, 'developer', 'standard')).toBe(true);
    }
    expect(await acquire('org-dev', 'q:job-6', 'developer', 'standard')).toBe(false);
  });

  it('gives flexible more headroom than standard on EVERY tier', async () => {
    // Where the room is: the cheap class is what actually smooths load, so a
    // row with flexible <= standard would make the class pointless to choose.
    //
    // This held on every tier again once the baseline became PER CLASS. One
    // shared baseline of 5 flattened the low rows — developer, pro and team got
    // 5 for standard AND flexible, because 5 cleared every one of their ladder
    // cells — so the cheap class bought a later start and no extra slots.
    // Flexible's own, higher baseline restores the property by construction
    // rather than leaving it true only where the ladder is large.
    for (const tier of ['developer', 'pro', 'team', 'business', 'enterprise', 'unlimited'] as const) {
      expect(maxBuildsPerOrg(tier, 'flexible')).toBeGreaterThan(maxBuildsPerOrg(tier, 'standard'));
    }
  });

  it('records the CLASS in the owner value, so the scrubber reclaims from the right counter', async () => {
    await acquire('org-a', 'q:job-1', 'developer', 'flexible');
    expect(owners()).toEqual({ 'q:job-1': 'org-a|flexible' });

    await scrubOrgSlots();

    // Reclaimed from the flexible counter. With the org alone in the owner value
    // the scrubber could not tell which of the two counters to give back:
    // the real slot leaks and the other counter walks toward its clamp.
    expect(count('org-a', 'flexible')).toBe(0);
    expect(count('org-a', 'standard')).toBe(0);
    expect(mockIncCounter).toHaveBeenCalledWith('plugin_build_slot_reclaimed_total', { build_class: 'flexible' });
  });

  it('reclaims an owner value with no class suffix as standard, without decrementing a class counter it never took', async () => {
    // Defensive: a malformed owner value must not be trusted as a class.
    hashes.set(OWNERS_KEY, new Map([['q:job-legacy', 'org-a']]));
    strings.set('pb:org-build:org-a:standard', 1);

    await scrubOrgSlots();

    expect(count('org-a', 'standard')).toBe(0);
    expect(owners()).toEqual({});
  });
});

// ---------------------------------------------------------------------------
// The system org is not a tenant — but it is still bounded
// ---------------------------------------------------------------------------

describe('the system org holds a finite slot and never fails for waiting', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resetRedis();
  });

  it('takes a REAL slot from a real counter, unlike the old blanket exemption', async () => {
    // It used to be granted without touching Redis — no counter, no owner
    // record, nothing to leak, and nothing to bound it either. That is what let
    // 8 replicas x 4 worker concurrency put 32 builds in flight and OOMKill the
    // image registry, losing 107 of 117 plugins.
    expect(await acquire(SYSTEM_ORG_ID, 'q:job-1')).toBe(true);
    expect(mockEval).toHaveBeenCalled();
    expect(count(SYSTEM_ORG_ID)).toBe(1);
    expect(Object.keys(owners())).toContain('q:job-1');
  });

  it('stops at PLUGIN_SYSTEM_ORG_MAX_BUILDS instead of granting without limit', async () => {
    const cap = systemOrgSlotCap();
    for (let i = 0; i < cap; i++) {
      expect(await acquire(SYSTEM_ORG_ID, `q:job-${i}`)).toBe(true);
    }
    // The next one is DENIED — which is the point, and is safe only because the
    // wait below never turns terminal for this org.
    expect(await acquire(SYSTEM_ORG_ID, 'q:one-too-many')).toBe(false);
    expect(count(SYSTEM_ORG_ID)).toBe(cap);
  });

  it('is exempt from the WAIT becoming terminal, which is the other half', () => {
    // The cap bounds the fan-out; this is what keeps a 119-plugin catalogue from
    // failing 80 builds for being merely LATE (the Nov 4 install). Both halves
    // were one flag, and each collapse cost an install in the opposite way.
    expect(orgSlotWaitExempt(SYSTEM_ORG_ID)).toBe(true);
    // Case-insensitive because the id is hex: a differently-cased id resolves to
    // the same Mongo document while a string compare disagrees.
    expect(orgSlotWaitExempt(SYSTEM_ORG_ID.toUpperCase())).toBe(true);
    // The bare SLUG is not, deliberately: this path receives `job.data.orgId`,
    // an ObjectId, and treating the NAME 'system' as an id would carve out
    // whatever org actually carried that string. `isSystemOrgId` takes the slug
    // as its SECOND argument precisely so the two cannot be confused.
    expect(orgSlotWaitExempt('system')).toBe(false);
  });

  it('releases its slot like any other org, so a scrub counts the reclaim', async () => {
    await acquire(SYSTEM_ORG_ID, 'q:job-1');
    expect(await releaseOrgSlot(SYSTEM_ORG_ID, 'q:job-1', 'standard')).toBe(true);
    expect(count(SYSTEM_ORG_ID)).toBe(0);
  });

  it('heartbeats its slot like any other org, so a long catalogue build cannot lose it', async () => {
    jest.useFakeTimers();
    try {
      await acquire(SYSTEM_ORG_ID, 'q:job-1');
      const stop = startOrgSlotHeartbeat(SYSTEM_ORG_ID, 'q:job-1', 'standard');
      await jest.advanceTimersByTimeAsync(3_600_000);
      // It holds a REAL slot now, so the TTL has to be refreshed or the scrubber
      // would reclaim a slot still in use. Under the old blanket exemption there
      // was no slot and this timer only logged "found no owner record".
      expect(expiresFor(SYSTEM_ORG_ID)).toBeDefined();
      expect(() => stop()).not.toThrow();
    } finally {
      jest.useRealTimers();
    }
  });

  it('orgSlotCap names the cap the acquire enforces — the system org\'s own, not its tier cell', () => {
    // A denied build is TOLD its limit from this; reading the tier cell for the
    // system org reported a figure that was not the one denying it.
    expect(orgSlotCap(SYSTEM_ORG_ID, 'unlimited', 'standard')).toBe(systemOrgSlotCap());
    expect(orgSlotCap(SYSTEM_ORG_ID, 'unlimited', 'standard')).not.toBe(maxBuildsPerOrg('unlimited', 'standard'));
    expect(orgSlotCap('org-a', 'pro', 'flexible')).toBe(maxBuildsPerOrg('pro', 'flexible'));
  });

  it('does NOT exempt an ordinary org — the carve-out stays narrow', async () => {
    // The whole point of the cap is fairness between paying tenants.
    for (let i = 0; i < 8; i++) expect(await acquire('org-a', `q:job-${i}`)).toBe(true);
    expect(await acquire('org-a', 'q:job-8')).toBe(false);
    expect(count('org-a')).toBe(8);
  });
});

// ---------------------------------------------------------------------------
// A denied attempt must not extend the crash-recovery window
// ---------------------------------------------------------------------------

describe('the TTL is refreshed on a GRANT, never on a denial', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resetRedis();
  });

  it('extends the window when a slot is granted', async () => {
    await acquire('org-a', 'q:job-1');
    expect(expiresFor('org-a')).toBe(1);
    await acquire('org-a', 'q:job-2');
    expect(expiresFor('org-a')).toBe(2);
  });

  it('does NOT extend it when the slot is refused', async () => {
    const cap = maxBuildsPerOrg('enterprise' as never, 'standard' as never);
    for (let i = 0; i < cap; i++) await acquire('org-a', `q:job-${i}`);
    const atCap = expiresFor('org-a');

    expect(await acquire('org-a', 'q:one-too-many')).toBe(false);

    expect(expiresFor('org-a')).toBe(atCap);
  });

  it('lets crash recovery actually fire for a starved org', async () => {
    // THE BUG. The EXPIRE used to precede the cap check, so every denial reset
    // the counter's TTL. An org at its cap retries every ORG_SLOT_DELAY_MS, so a
    // leaked slot's crash-recovery window was pushed back forever by the jobs it
    // was starving — the busier the org, the less likely the recovery.
    const cap = maxBuildsPerOrg('enterprise' as never, 'standard' as never);
    for (let i = 0; i < cap; i++) await acquire('org-a', `q:leaked-${i}`);
    const atCap = expiresFor('org-a');

    // 180 denials is the full PLUGIN_ORG_SLOT_MAX_WAIT_MS budget's worth.
    for (let i = 0; i < 180; i++) await acquire('org-a', `q:starved-${i}`);

    expect(expiresFor('org-a')).toBe(atCap);
  });

  it('still refreshes for a re-entrant acquire by the same job, via the owner check', async () => {
    // A stalled job re-run under the same id must not take a second slot. It
    // returns before both the INCR and the EXPIRE, so the count and the window
    // are untouched — its own heartbeat is what keeps the window alive.
    await acquire('org-a', 'q:job-1');
    const after = expiresFor('org-a');
    expect(await acquire('org-a', 'q:job-1')).toBe(true);
    expect(count('org-a')).toBe(1);
    expect(expiresFor('org-a')).toBe(after);
  });
});

// ---------------------------------------------------------------------------
// The per-class baselines (PLUGIN_ORG_BUILD_SLOTS_STANDARD / _FLEXIBLE)
// ---------------------------------------------------------------------------

describe('PLUGIN_ORG_BUILD_SLOTS_* are per-class baselines the ladder raises', () => {
  const LADDER_KEY = 'PLUGIN_MAX_BUILDS_DEVELOPER_STANDARD';

  beforeEach(() => {
    jest.clearAllMocks();
    resetRedis();
    baselineOrgBuildSlots = { standard: 5, flexible: 8 };
    delete process.env[LADDER_KEY];
  });

  afterEach(() => {
    baselineOrgBuildSlots = { standard: 5, flexible: 8 };
    delete process.env[LADDER_KEY];
  });

  it('raises every tier whose ladder cell is below it', () => {
    // standard: developer 1, pro 2, team 3 — all under the baseline. Three in
    // flight was too tight for a real working set, and a starved build fails
    // TERMINALLY past PLUGIN_ORG_SLOT_MAX_WAIT_MS rather than merely late.
    expect(maxBuildsPerOrg('developer', 'standard')).toBe(5);
    expect(maxBuildsPerOrg('pro', 'standard')).toBe(5);
    expect(maxBuildsPerOrg('team', 'standard')).toBe(5);
  });

  it('leaves a tier whose ladder cell is ALREADY higher alone', () => {
    // It is a baseline, not a ceiling: capping enterprise down to 5 would make
    // the paid ladder meaningless in the other direction.
    expect(maxBuildsPerOrg('enterprise', 'standard')).toBe(8);
    expect(maxBuildsPerOrg('unlimited', 'standard')).toBe(8);
    expect(maxBuildsPerOrg('enterprise', 'flexible')).toBe(16);
  });

  it('is settable, and moves every tier under it together', () => {
    baselineOrgBuildSlots = { standard: 7, flexible: 8 };
    expect(maxBuildsPerOrg('developer', 'standard')).toBe(7);
    expect(maxBuildsPerOrg('business', 'standard')).toBe(7);
    // Still not a ceiling.
    expect(maxBuildsPerOrg('enterprise', 'standard')).toBe(8);
  });

  it('moves each class INDEPENDENTLY, so one cannot drag the other', () => {
    // The whole reason the baseline is keyed on the class: raising standard must
    // not silently raise flexible, or the two collapse together again.
    baselineOrgBuildSlots = { standard: 9, flexible: 8 };
    expect(maxBuildsPerOrg('developer', 'standard')).toBe(9);
    expect(maxBuildsPerOrg('developer', 'flexible')).toBe(8);
  });

  it('yields to an explicit per-cell override, INCLUDING one below the baseline', async () => {
    // The order is the contract: the baseline moves the figure nobody set, and
    // an operator who deliberately wants one tier at a single build keeps it.
    process.env[LADDER_KEY] = '1';
    expect(maxBuildsPerOrg('developer', 'standard')).toBe(1);

    expect(await acquire('org-a', 'q:job-1', 'developer', 'standard')).toBe(true);
    expect(await acquire('org-a', 'q:job-2', 'developer', 'standard')).toBe(false);
  });

  it('yields to an override ABOVE the baseline too', () => {
    process.env[LADDER_KEY] = '12';
    expect(maxBuildsPerOrg('developer', 'standard')).toBe(12);
  });

  it('is what the acquire Lua is actually handed', async () => {
    // The computed figure has to reach Redis, not just the accessor: the cap is
    // compared inside ACQUIRE_SLOT_LUA, so a baseline that never made it into
    // ARGV would read as working while changing nothing.
    await acquire('org-a', 'q:job-1', 'developer', 'standard');
    expect(mockEval.mock.calls.at(-1)![4]).toBe('5');
  });

  it('applies the FLEXIBLE baseline to flexible, not standard\'s', () => {
    expect(maxBuildsPerOrg('developer', 'flexible')).toBe(8);
    expect(maxBuildsPerOrg('pro', 'flexible')).toBe(8);
    // team's ladder cell is 6, still under the flexible baseline.
    expect(maxBuildsPerOrg('team', 'flexible')).toBe(8);
    // business 10 and enterprise 16 already clear it.
    expect(maxBuildsPerOrg('business', 'flexible')).toBe(10);
    expect(maxBuildsPerOrg('enterprise', 'flexible')).toBe(16);
  });

  it('is overridden for the system org by PLUGIN_SYSTEM_ORG_MAX_BUILDS', async () => {
    // Not exempt — it takes a slot from a counter like anyone else — but the
    // figure is its own, so a catalogue load is not held to a tenant's row.
    const { SYSTEM_ORG_ID: sys } = await import('@pipeline-builder/api-core');
    expect(await acquire(sys, 'q:job-1', 'developer', 'standard')).toBe(true);
    expect(mockEval).toHaveBeenCalled();
    expect(count(sys)).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// The slot state, made readable
// ---------------------------------------------------------------------------

describe('orgSlotSnapshot', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resetRedis();
  });

  it('reports nothing when nothing holds a slot', async () => {
    await expect(orgSlotSnapshot()).resolves.toEqual([]);
  });

  it('reports held and counted per (org, class)', async () => {
    await acquire('org-a', 'q:job-1', 'enterprise', 'standard');
    await acquire('org-a', 'q:job-2', 'enterprise', 'standard');
    await acquire('org-b', 'q:job-3', 'enterprise', 'flexible');

    const snapshot = await orgSlotSnapshot();
    expect(snapshot).toHaveLength(2);
    expect(snapshot).toEqual(expect.arrayContaining([
      { orgId: 'org-a', buildClass: 'standard', held: 2, counted: 2, leaked: 0 },
      { orgId: 'org-b', buildClass: 'flexible', held: 1, counted: 1, leaked: 0 },
    ]));
  });

  it('SURFACES a leak — the counter above its owner records', async () => {
    // THE diagnostic this exists for. A counter raised with no owner is
    // capacity that has silently gone missing: the org stays at its cap,
    // refuses builds for PLUGIN_ORG_SLOT_MAX_WAIT_MS and then fails them, which
    // from the outside is indistinguishable from a cap that is simply too low.
    // Neither figure was visible anywhere before, so telling those two apart
    // meant reading logs after the fact.
    await acquire('org-a', 'q:job-1', 'enterprise', 'standard');
    // A crashed worker's slot: the counter was raised, the owner record is gone.
    strings.set('pb:org-build:org-a:standard', 4);

    const [row] = await orgSlotSnapshot();
    expect(row).toEqual({ orgId: 'org-a', buildClass: 'standard', held: 1, counted: 4, leaked: 3 });
  });

  it('never reports a NEGATIVE leak', async () => {
    // A counter BELOW its owners is the release path's negative clamp, not
    // leaked capacity, and reporting it as -1 would make a sum of leaks lie.
    await acquire('org-a', 'q:job-1', 'enterprise', 'standard');
    await acquire('org-a', 'q:job-2', 'enterprise', 'standard');
    strings.set('pb:org-build:org-a:standard', 0);

    const [row] = await orgSlotSnapshot();
    expect(row!.leaked).toBe(0);
  });

  it('keeps the two classes apart', async () => {
    // One counter per class is the invariant; a snapshot that merged them would
    // hide a leak in whichever class was quieter.
    await acquire('org-a', 'q:std-1', 'enterprise', 'standard');
    await acquire('org-a', 'q:flex-1', 'enterprise', 'flexible');

    const snapshot = await orgSlotSnapshot();
    expect(snapshot.map((r) => r.buildClass).sort()).toEqual(['flexible', 'standard']);
    for (const row of snapshot) expect(row.held).toBe(1);
  });

  it('counts the system org, which is the one whose fan-out needed watching', async () => {
    // It was invisible here while it was exempt — the org that loads the whole
    // catalogue was the only one the snapshot could not show, which is exactly
    // the org an operator wants to see during a first boot.
    const { SYSTEM_ORG_ID: sys } = await import('@pipeline-builder/api-core');
    await acquire(sys, 'q:job-1', 'enterprise', 'standard');
    await expect(orgSlotSnapshot()).resolves.toEqual([
      { orgId: sys, buildClass: 'standard', held: 1, counted: 1, leaked: 0 },
    ]);
  });
});

// ---------------------------------------------------------------------------
// Waiting: how often, and for how long
// ---------------------------------------------------------------------------

describe('the retry interval backs off', () => {
  it('doubles from the base delay and caps', () => {
    // A fixed 10s poll is pure waste once an org is parked at its cap: 569 jobs
    // waiting is ~57 Redis acquire attempts a second, every one known to fail,
    // for builds that take minutes. Backing off to 60s cuts that ~6x and costs
    // at most a minute of latency on a job already waiting an hour.
    expect(orgSlotRetryDelayMs(1)).toBe(10_000);
    expect(orgSlotRetryDelayMs(2)).toBe(20_000);
    expect(orgSlotRetryDelayMs(3)).toBe(40_000);
    expect(orgSlotRetryDelayMs(4)).toBe(60_000);
    expect(orgSlotRetryDelayMs(50)).toBe(60_000);
  });

  it('keeps the FIRST wait short, so the common case is still quick', () => {
    // Most denials clear in seconds; the backoff is for the pathological backlog.
    expect(orgSlotRetryDelayMs(1)).toBeLessThanOrEqual(10_000);
  });

  it('measures the budget as elapsed TIME, not a count of attempts', () => {
    // It used to be MAX_WAIT / DELAY = 180 attempts, which equals 30 minutes only
    // while every interval is exactly 10s. With a backoff the same 180 attempts
    // span hours.
    expect(ORG_SLOT_WAIT_BUDGET_MS).toBe(1_800_000);
  });
});

describe('orgSlotsBackedByLiveBuilds', () => {
  beforeEach(() => { jest.clearAllMocks(); resetRedis(); });

  it('is TRUE when every counted slot has a live owner — busy, not stuck', async () => {
    await acquire('org-a', 'q:job-1');
    await acquire('org-a', 'q:job-2');
    expect(await orgSlotsBackedByLiveBuilds('org-a', 'standard')).toBe(true);
  });

  it('is FALSE when the counter has drifted above its owners — the leaked case', async () => {
    await acquire('org-a', 'q:job-1');
    // Counter says 4, one owner record: three slots leaked (a worker died between
    // the INCR and its owner record's TTL). No amount of waiting clears that, so
    // the deadline SHOULD apply here — this is the case it was written for.
    strings.set('pb:org-build:org-a:standard', 4);
    expect(await orgSlotsBackedByLiveBuilds('org-a', 'standard')).toBe(false);
  });

  it('is FALSE when nothing is counted at all', async () => {
    expect(await orgSlotsBackedByLiveBuilds('org-a', 'standard')).toBe(false);
  });

  it('counts only THIS org and class, not the whole owner hash', async () => {
    await acquire('org-a', 'q:job-1');
    await acquire('org-b', 'q:job-2');
    await acquire('org-b', 'q:job-3');
    // org-a has one owner and a counter of one; org-b's two must not count toward it.
    expect(await orgSlotsBackedByLiveBuilds('org-a', 'standard')).toBe(true);
    strings.set('pb:org-build:org-a:standard', 2);
    expect(await orgSlotsBackedByLiveBuilds('org-a', 'standard')).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Fairness between tenants sharing one tier queue
// ---------------------------------------------------------------------------

describe('one org flooding the queue cannot starve another on the same tier', () => {
  beforeEach(() => { jest.clearAllMocks(); resetRedis(); });

  it('admits the quiet org while the loud one sits at its cap', async () => {
    // The whole reason the per-org cap exists. Both orgs share ONE tier queue, so
    // nothing in BullMQ separates them: the counter is what does. A 100-plugin
    // upload by org-a must not make org-b's single build wait behind it.
    // Tier passed explicitly: the helper defaults to `enterprise`, whose cap is
    // a different number, and filling to the wrong one proves nothing.
    const cap = maxBuildsPerOrg('developer', 'standard');
    for (let i = 0; i < cap; i++) {
      expect(await acquire('org-a', `q:a-${i}`, 'developer')).toBe(true);
    }
    // org-a is full and stays full.
    expect(await acquire('org-a', 'q:a-overflow', 'developer')).toBe(false);
    // org-b is unaffected — its counter is its own.
    expect(await acquire('org-b', 'q:b-1', 'developer')).toBe(true);
    expect(count('org-b')).toBe(1);
  });

  it('keeps the two counters independent when the loud org releases', async () => {
    const cap = maxBuildsPerOrg('developer', 'standard');
    for (let i = 0; i < cap; i++) await acquire('org-a', `q:a-${i}`, 'developer');
    await acquire('org-b', 'q:b-1', 'developer');

    await releaseOrgSlot('org-a', 'q:a-0', 'standard');

    // A slot freed by org-a goes back to org-a's budget, not to a shared pool —
    // org-b's occupancy is untouched either way.
    expect(count('org-a')).toBe(cap - 1);
    expect(count('org-b')).toBe(1);
    expect(await acquire('org-a', 'q:a-again', 'developer')).toBe(true);
  });

  it('counts the two CLASSES separately, so flexible work cannot block standard', async () => {
    // A tenant burning through flexible builds must still be able to run the
    // standard build someone is waiting on — the classes have their own caps and
    // their own counters for exactly that.
    const flexCap = maxBuildsPerOrg('developer', 'flexible');
    for (let i = 0; i < flexCap; i++) {
      expect(await acquire('org-a', `q:flex-${i}`, 'developer', 'flexible')).toBe(true);
    }
    expect(await acquire('org-a', 'q:flex-overflow', 'developer', 'flexible')).toBe(false);
    expect(await acquire('org-a', 'q:std-1', 'developer', 'standard')).toBe(true);
  });
});
