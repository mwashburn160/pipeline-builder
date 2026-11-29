// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import crypto from 'crypto';
import https from 'https';
import { URL } from 'url';
import { createLogger } from '@pipeline-builder/api-core';

const logger = createLogger('marketplace-helpers');

// SNS Message Types

/** SNS message envelope. */
export interface SNSMessage {
  Type: 'SubscriptionConfirmation' | 'Notification' | 'UnsubscribeConfirmation';
  MessageId: string;
  TopicArn: string;
  Subject?: string;
  Message: string;
  Timestamp: string;
  SignatureVersion: string;
  Signature: string;
  SigningCertURL: string;
  SubscribeURL?: string;
  Token?: string;
}

// SNS Signature Verification

/** Pin signing-cert and SubscribeURL hosts to the SNS-owned pattern, not any *.amazonaws.com. */
const SNS_CERT_HOST_RE = /^sns\.[a-z0-9-]+\.amazonaws\.com$/;

/** Cap the body size we accept from the signing-cert endpoint (PEM files are ~2 KB). */
const MAX_CERT_BYTES = 64 * 1024;

/** Network timeout for the signing-cert download and subscription-confirm GETs. */
const HTTP_TIMEOUT_MS = 5000;

/** In-process cache: cert URL → PEM. Certs rotate on a multi-year cadence. */
const certCache = new Map<string, string>();

/** The URL when it is HTTPS on sns.<region>.amazonaws.com, else null. */
function snsHostUrl(raw: string): URL | null {
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' && SNS_CERT_HOST_RE.test(url.hostname) ? url : null;
  } catch {
    return null;
  }
}

/** Validate the signing certificate URL — must be an HTTPS `.pem` from sns.<region>.amazonaws.com. */
function isValidCertUrl(certUrl: string): boolean {
  return snsHostUrl(certUrl)?.pathname.endsWith('.pem') ?? false;
}

/** Cheap sanity check that a body looks like a PEM certificate before trusting/caching it. */
function looksLikePemCert(body: string): boolean {
  return body.includes('-----BEGIN CERTIFICATE-----')
    && body.includes('-----END CERTIFICATE-----');
}

/** Download a PEM certificate from the given URL, capped at MAX_CERT_BYTES. */
function downloadCert(url: string): Promise<string> {
  const cached = certCache.get(url);
  if (cached) return Promise.resolve(cached);

  return new Promise((resolve, reject) => {
    const req = https
      .get(url, (res) => {
        // Only trust/cache a 200. A 503/error page must NOT be cached — a single
        // bad response would otherwise poison the cache forever and reject ALL
        // marketplace notifications until the process restarts.
        if (res.statusCode !== 200) {
          res.resume(); // drain so the socket can be freed
          reject(new Error(`Cert download failed with status ${res.statusCode}`));
          return;
        }
        let data = '';
        let size = 0;
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          size += Buffer.byteLength(chunk);
          if (size > MAX_CERT_BYTES) {
            res.destroy(new Error('Cert response exceeds size cap'));
            return;
          }
          data += chunk;
        });
        res.on('end', () => {
          // Guard the parse: only cache a body that actually looks like a PEM
          // cert, so a truncated/HTML error body can't be cached or fed to the
          // verifier.
          if (!looksLikePemCert(data)) {
            reject(new Error('Cert response is not a PEM certificate'));
            return;
          }
          certCache.set(url, data);
          resolve(data);
        });
        res.on('error', reject);
      })
      .on('error', reject);
    req.setTimeout(HTTP_TIMEOUT_MS, () => {
      req.destroy(new Error('Cert download timed out'));
    });
  });
}

/**
 * Build the string-to-sign for an SNS message.
 * Field ordering varies by message type per AWS specification. For
 * SubscriptionConfirmation / UnsubscribeConfirmation, AWS includes the
 * `Token` field alongside `SubscribeURL` in the signed payload.
 */
function buildStringToSign(message: SNSMessage): string {
  const fields: string[] = [];

  if (message.Type === 'Notification') {
    fields.push('Message', message.Message);
    fields.push('MessageId', message.MessageId);
    if (message.Subject) fields.push('Subject', message.Subject);
    fields.push('Timestamp', message.Timestamp);
    fields.push('TopicArn', message.TopicArn);
    fields.push('Type', message.Type);
  } else {
    // SubscriptionConfirmation or UnsubscribeConfirmation
    fields.push('Message', message.Message);
    fields.push('MessageId', message.MessageId);
    fields.push('SubscribeURL', message.SubscribeURL || '');
    fields.push('Timestamp', message.Timestamp);
    fields.push('Token', message.Token || '');
    fields.push('TopicArn', message.TopicArn);
    fields.push('Type', message.Type);
  }

  return fields.map((f) => f + '\n').join('');
}

/**
 * Verify the signature of an SNS message.
 * Downloads the signing certificate and validates the signature.
 * SignatureVersion '1' uses SHA1withRSA; '2' uses SHA256withRSA.
 *
 * Those are AWS's (Java) names. Node's `crypto.createVerify` does not know them
 * and throws ERR_CRYPTO_INVALID_DIGEST — which the catch below turned into a
 * silent `false`, so EVERY SNS message (including the subscription
 * confirmation) was rejected with a 403. Use the OpenSSL names.
 */
export async function verifySNSSignature(message: SNSMessage): Promise<boolean> {
  try {
    let algorithm: 'RSA-SHA1' | 'RSA-SHA256';
    if (message.SignatureVersion === '1') {
      algorithm = 'RSA-SHA1';
    } else if (message.SignatureVersion === '2') {
      algorithm = 'RSA-SHA256';
    } else {
      logger.warn('Unsupported SNS signature version', { version: message.SignatureVersion });
      return false;
    }

    if (!isValidCertUrl(message.SigningCertURL)) {
      logger.warn('Invalid SNS signing certificate URL', { url: message.SigningCertURL });
      return false;
    }

    const cert = await downloadCert(message.SigningCertURL);
    const stringToSign = buildStringToSign(message);

    const verifier = crypto.createVerify(algorithm);
    verifier.update(stringToSign);
    return verifier.verify(cert, message.Signature, 'base64');
  } catch (error) {
    logger.error('Failed to verify SNS signature', { error });
    return false;
  }
}

/**
 * Confirm an SNS subscription by fetching the SubscribeURL. The URL arrives in
 * a signed, topic-checked message, but it is still a server-side GET of a URL
 * taken from a request body, so it is pinned to the SNS host like the signing
 * cert — never an internal address.
 */
export async function confirmSNSSubscription(subscribeUrl: string): Promise<void> {
  if (!snsHostUrl(subscribeUrl)) {
    throw new Error('SubscribeURL is not an HTTPS URL on an SNS host');
  }
  return new Promise((resolve, reject) => {
    const req = https
      .get(subscribeUrl, (res) => {
        res.on('data', () => { /* drain */ });
        res.on('end', () => {
          // Reject a non-2xx confirm so the SNS handler's catch releases the
          // dedupe claim and SNS retries — otherwise a transient 4xx/5xx on the
          // AWS confirm page would be marked "done" and the topic stays
          // permanently unconfirmed (no lifecycle notifications ever arrive).
          const status = res.statusCode ?? 0;
          if (status >= 200 && status < 300) resolve();
          else reject(new Error(`SNS subscription confirm returned HTTP ${status}`));
        });
        res.on('error', reject);
      })
      .on('error', reject);
    req.setTimeout(HTTP_TIMEOUT_MS, () => {
      req.destroy(new Error('SNS subscription confirm timed out'));
    });
  });
}
