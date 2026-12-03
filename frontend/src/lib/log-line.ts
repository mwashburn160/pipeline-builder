// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * A stored log line, read for display.
 *
 * Alloy keeps each service's whole JSON record as the line (it used to reduce
 * it to the message and drop every other field). The viewer shows the record's
 * `message` as the line text and every other key as a field; the fields that
 * explain a failure come first. A line that isn't a JSON object — nginx,
 * postgres, any non-Node container — is shown exactly as stored.
 */

/** The fields that say WHY, shown ahead of the rest in this order. */
const REASON_FIELDS = ['error', 'status', 'code', 'requestId'] as const;

export interface ParsedLogLine {
  /** The record's `message`, or the whole line when there is none. */
  message: string;
  /** Every other key, reason fields first, then alphabetical; values as text. */
  fields: Array<[key: string, value: string]>;
}

function asText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === null || typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value);
}

export function parseLogLine(line: string): ParsedLogLine {
  const plain: ParsedLogLine = { message: line, fields: [] };
  if (!line.trimStart().startsWith('{')) return plain;
  let record: unknown;
  try {
    record = JSON.parse(line);
  } catch {
    return plain;
  }
  if (!record || typeof record !== 'object' || Array.isArray(record)) return plain;
  const entries = record as Record<string, unknown>;
  const message = typeof entries.message === 'string' ? entries.message : line;
  const keys = Object.keys(entries).filter((k) => !(k === 'message' && message !== line));
  const rank = (k: string) => {
    const i = (REASON_FIELDS as readonly string[]).indexOf(k);
    return i === -1 ? REASON_FIELDS.length : i;
  };
  keys.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  return { message, fields: keys.map((k) => [k, asText(entries[k])]) };
}
