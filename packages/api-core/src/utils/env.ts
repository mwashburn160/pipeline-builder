// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Typed environment-variable readers with consistent parsing + defaults.
 *
 * Hand-rolled `parseInt(process.env.X || '…', 10)` / `process.env.X === 'true'`
 * drifts (the same var parsed with different defaults in different packages)
 * and silently returns the default on a typo'd name. These helpers centralize the parsing so a value
 * is read the same way everywhere, and make shared constants importable rather
 * than re-derived (see `MAX_PAGE_LIMIT` / `DEFAULT_PAGE_LIMIT` in
 * `validation/common-schemas.ts`).
 */

/**
 * A camelCase name as the env-var fragment that configures it:
 * `apiCalls` → `API_CALLS`, `supportPremiumContacts` → `SUPPORT_PREMIUM_CONTACTS`.
 *
 * Here, in the env module, because the two callers are in different PACKAGES —
 * `plan-tiers.ts` builds `PLAN_TIER_<TIER>_<LIMIT>` and api/quota's config
 * builds `QUOTA_DEFAULT_<TYPE>` — and each had its own copy of the same regex.
 * Two spellings of one transform is a drift waiting to happen: "fixing" either
 * one would silently rename half of an operator's configured knobs.
 */
export function envNameFragment(name: string): string {
  return name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toUpperCase();
}

/**
 * Values an operator SET that a reader could not honour as written, keyed by
 * variable name. A reader never throws, because many of them run at import time
 * (a module constant, a config object) and in test suites that pin the
 * fallback; instead it falls back (or clamps) and records the problem here.
 * {@link assertEnvValid} turns the record into a refused start-up: every
 * service calls it before opening its port, so a typo'd `HTTP_CLIENT_TIMEOUT_MS=5s`
 * or an out-of-range `AI_MAX_RETRIES=50` stops the boot with a message naming
 * the variable instead of silently shipping a value nobody wrote.
 */
const problems = new Map<string, string>();

/** Set once {@link assertEnvValid} has run; a later bad read only warns. */
let bootChecked = false;

function recordProblem(name: string, message: string): void {
  if (problems.has(name)) return;
  problems.set(name, message);
  if (bootChecked) {
    // A value read lazily after start-up (a per-request getter) can no longer
    // stop the boot; say so once rather than falling back in silence. This
    // module is a leaf below the logger, hence console.
    // eslint-disable-next-line no-console -- leaf module, no logger available
    console.warn(`Invalid environment variable ${message}`);
  }
}

/**
 * Throw one error listing every environment variable a reader could not honour
 * (malformed, out of range, not one of the allowed values). Call it at start-up
 * AFTER the service's config modules are loaded and BEFORE listening.
 */
export function assertEnvValid(): void {
  bootChecked = true;
  if (problems.size === 0) return;
  const lines = [...problems.values()].map((m) => `  - ${m}`);
  throw new Error(`Invalid environment configuration:\n${lines.join('\n')}`);
}

/** The recorded problems, by variable name — for tests and diagnostics. */
export function envProblems(): ReadonlyMap<string, string> {
  return problems;
}

/** Forget recorded problems — for tests that set and clear bad values. */
export function resetEnvProblems(): void {
  problems.clear();
  bootChecked = false;
}

/**
 * Clamp `n` into `min..max`. `raw` is the operator's value, or `undefined` when
 * `n` is the code default (clamped quietly: there is nothing to tell an operator).
 */
function clampRange(name: string, raw: string | undefined, n: number, opts?: { min?: number; max?: number }): number {
  let out = n;
  if (opts?.min !== undefined && out < opts.min) out = opts.min;
  if (opts?.max !== undefined && out > opts.max) out = opts.max;
  if (out !== n && raw !== undefined) {
    const range = `${opts?.min ?? '-∞'}..${opts?.max ?? '∞'}`;
    recordProblem(name, `${name}="${raw}" is outside the allowed range ${range}`);
  }
  return out;
}

/**
 * Parse an integer env var. Unset / blank → `def`. Optional `min`/`max` clamp
 * the result.
 *
 * STRICT on purpose: `parseInt` accepts `50.5` (→ 50) and `12abc` (→ 12), which
 * is how a typo'd quota limit or timeout silently ships a value nobody wrote.
 * Anything that isn't `-?\d+` falls back to the code default, and that value
 * (like one outside `min`/`max`) is recorded for {@link assertEnvValid}.
 */
export function envInt(name: string, def: number, opts?: { min?: number; max?: number }): number {
  const raw = process.env[name];
  const trimmed = raw?.trim() ?? '';
  if (trimmed === '') return clampRange(name, undefined, def, opts);
  if (!/^[+-]?\d+$/.test(trimmed) || !Number.isSafeInteger(Number.parseInt(trimmed, 10))) {
    recordProblem(name, `${name}="${raw}" is not an integer`);
    return clampRange(name, undefined, def, opts);
  }
  return clampRange(name, trimmed, Number.parseInt(trimmed, 10), opts);
}

/**
 * Parse a decimal env var (`0.25`, `10`, `-1.5`). Unset / blank → `def`.
 * Malformed (`0.5abc`, `1e`) → `def`, recorded; `min`/`max` clamp, recorded.
 */
export function envFloat(name: string, def: number, opts?: { min?: number; max?: number }): number {
  const raw = process.env[name];
  const trimmed = raw?.trim() ?? '';
  if (trimmed === '') return clampRange(name, undefined, def, opts);
  if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(trimmed)) {
    recordProblem(name, `${name}="${raw}" is not a number`);
    return clampRange(name, undefined, def, opts);
  }
  return clampRange(name, trimmed, Number(trimmed), opts);
}

/**
 * Parse a boolean env var. `true`/`1`/`yes`/`on` → true, `false`/`0`/`no`/`off`
 * → false (case-insensitive); unset / blank → `def`; anything else → `def`, recorded.
 */
export function envBool(name: string, def: boolean): boolean {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return def;
  const v = raw.trim().toLowerCase();
  if (v === 'true' || v === '1' || v === 'yes' || v === 'on') return true;
  if (v === 'false' || v === '0' || v === 'no' || v === 'off') return false;
  recordProblem(name, `${name}="${raw}" is not a boolean (true/false, 1/0, yes/no, on/off)`);
  return def;
}

/** Read a string env var; unset / blank → `def`. */
export function envStr(name: string, def: string): string {
  const raw = process.env[name];
  return raw === undefined || raw.trim() === '' ? def : raw;
}

/**
 * Read a comma-separated list: entries trimmed, blanks dropped. Unset / blank →
 * `def` (a copy). The one parse for every `A, B ,,C` list knob, so no two of
 * them disagree about whitespace or empty entries.
 */
export function envList(name: string, def: readonly string[] = []): string[] {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return [...def];
  return raw.split(',').map((s) => s.trim()).filter(Boolean);
}

/**
 * Read an enumerated env var, matched case-insensitively and returned in its
 * canonical spelling. Unset / blank → `def`. A value outside `allowed` → `def`,
 * recorded for {@link assertEnvValid}, so `BILLING_PROVIDER=strpe` refuses the
 * boot instead of running the fallback provider.
 */
export function envOneOf<T extends string>(name: string, allowed: readonly T[], def: T): T {
  const raw = process.env[name];
  const v = raw?.trim().toLowerCase() ?? '';
  if (v === '') return def;
  const hit = allowed.find((a) => a.toLowerCase() === v);
  if (hit !== undefined) return hit;
  recordProblem(name, `${name}="${raw}" must be one of ${allowed.join(', ')}`);
  return def;
}

/**
 * Read a value whose format only the caller can check (a currency code, an
 * ARN, a URL): `parse` gets the set, trimmed value and returns the parsed
 * result or THROWS an Error saying what is wrong (`must be a 3-letter ISO 4217
 * code`). Unset / blank → `def`. A throw → `def`, recorded as
 * `NAME="raw" <message>` for {@link assertEnvValid} — the same refuse-at-boot
 * contract as every other reader, instead of a module that throws at import.
 */
export function envParsed<T>(name: string, def: T, parse: (raw: string) => T): T {
  const raw = process.env[name];
  const trimmed = raw?.trim() ?? '';
  if (trimmed === '') return def;
  try {
    return parse(trimmed);
  } catch (err) {
    recordProblem(name, `${name}="${raw}" ${err instanceof Error ? err.message : String(err)}`);
    return def;
  }
}

/**
 * Read a JSON-valued env var (a lookup map, a list of tiers, webhook
 * instances). Unset / blank → `def`. Malformed JSON → `def`, recorded; valid
 * JSON is handed to `parse`, which returns the typed value or THROWS an Error
 * saying what is wrong with the shape (`must be a JSON object`) → `def`,
 * recorded. The recorded message never echoes the value: JSON settings carry
 * bearer tokens (ALERT_WEBHOOK_INSTANCES) and run long.
 */
export function envJson<T>(name: string, def: T, parse: (value: unknown) => T): T {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return def;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    recordProblem(name, `${name} is not valid JSON`);
    return def;
  }
  try {
    return parse(value);
  } catch (err) {
    recordProblem(name, `${name} ${err instanceof Error ? err.message : String(err)}`);
    return def;
  }
}

/**
 * Run a reader and THROW if it could not honour the operator's value, instead
 * of only recording it. For entry points that never reach a service's
 * `startServer` (a CLI, a Lambda handler, a CDK synth) and so have no start-up
 * check to defer to: there the first read IS start-up.
 */
function strict<T>(name: string, read: () => T): T {
  const before = problems.get(name);
  problems.delete(name);
  const value = read();
  const problem = problems.get(name);
  if (problem !== undefined) throw new Error(`Invalid environment variable ${problem}`);
  if (before !== undefined) problems.set(name, before);
  return value;
}

/** {@link envInt}, throwing `Invalid environment variable NAME="…" is not an integer` (or out of range). */
export function envIntStrict(name: string, def: number, opts?: { min?: number; max?: number }): number {
  return strict(name, () => envInt(name, def, opts));
}

/** {@link envFloat}, throwing on a malformed or out-of-range value. */
export function envFloatStrict(name: string, def: number, opts?: { min?: number; max?: number }): number {
  return strict(name, () => envFloat(name, def, opts));
}

/** {@link envBool}, throwing on an unrecognised value. */
export function envBoolStrict(name: string, def: boolean): boolean {
  return strict(name, () => envBool(name, def));
}

/** {@link envOneOf}, throwing on a value outside `allowed`. */
export function envOneOfStrict<T extends string>(name: string, allowed: readonly T[], def: T): T {
  return strict(name, () => envOneOf(name, allowed, def));
}

/**
 * Is a Postgres read replica configured AND switched on?
 *
 * Lives in api-core, not pipeline-data, even though the read POOL does. It is
 * pure env logic with no database dependency, and BOTH packages need it:
 * pipeline-data to decide whether to build the pool, and api-server's
 * tenant-context middleware to decide whether the cross-request write pin is in
 * play at all.
 *
 * WHY THAT PLACEMENT IS LOAD-BEARING, not taste. api-server's middleware runs in
 * EVERY service, and 91 test suites stub `@pipeline-builder/pipeline-data` with
 * `stubModule`, which THROWS on access to an export the suite did not override —
 * deliberately, to force explicitness. So reaching into pipeline-data from the
 * middleware turned every one of those suites into a 500, and patching 91 stubs
 * would only defer the next one. api-core's mocks spread `requireActual`, so a
 * symbol here is available to all of them without a single stub edit.
 *
 * `DB_READ_ENABLED=false` is the KILL SWITCH: it forces every read back to the
 * primary without a redeploy or a manifest change, which the unset-host fallback
 * does not cover. Unset host answers "there is no replica"; the kill switch
 * answers "there is one and I do not trust it".
 *
 * `.trim()` matters: `DB_READ_HOST=" "` from a stray space must not read as
 * "a replica exists".
 */
export function isReadReplicaConfigured(): boolean {
  if (!envBool('DB_READ_ENABLED', true)) return false;
  return envStr('DB_READ_HOST', '').trim().length > 0;
}
