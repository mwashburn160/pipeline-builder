// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { base64UrlDecode } from './api/util';
import { EPOCH_MS_THRESHOLD } from './constants';

interface JwtPayload {
  [key: string]: unknown;
}

interface JwtParts {
  header: Record<string, unknown>;
  payload: JwtPayload;
  signature: string;
}

export function decodeJwt(token: string): JwtParts | null {
  try {
    const [rawHeader, rawPayload, signature, ...extra] = token.split('.');
    if (rawHeader === undefined || rawPayload === undefined || signature === undefined || extra.length > 0) return null;
    const header = JSON.parse(base64UrlDecode(rawHeader));
    const payload = JSON.parse(base64UrlDecode(rawPayload));
    return { header, payload, signature };
  } catch {
    return null;
  }
}

export function formatTimestamp(value: unknown): string | null {
  if (typeof value !== 'number') return null;
  const ms = value < EPOCH_MS_THRESHOLD ? value * 1000 : value;
  return new Date(ms).toLocaleString();
}

export function isExpired(payload: JwtPayload): boolean {
  if (typeof payload.exp !== 'number') return false;
  return Date.now() > payload.exp * 1000;
}

export function expiresIn(payload: JwtPayload): string | null {
  if (typeof payload.exp !== 'number') return null;
  const diff = payload.exp * 1000 - Date.now();
  if (diff <= 0) return 'Expired';
  const mins = Math.floor(diff / 60000);
  const hrs = Math.floor(mins / 60);
  const days = Math.floor(hrs / 24);
  if (days > 0) return `${days}d ${hrs % 24}h`;
  if (hrs > 0) return `${hrs}h ${mins % 60}m`;
  return `${mins}m`;
}
