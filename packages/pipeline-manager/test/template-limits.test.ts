// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * CloudFormation's hard limits on the templates the CLI deploys into a customer
 * account. Over any of them, CreateChangeSet fails with "Template format error"
 * AFTER the platform has registered a pending connector — so `infra
 * setup-account --deploy` could not deploy at all while the account stack's
 * Description was 1,065 characters (limit 1,024). Checked on the raw files and
 * on the rendered templates (the render adds statements, never descriptions,
 * but the size limit is on what is uploaded).
 */

import { readFileSync, readdirSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { describe, it, expect } from '@jest/globals';

const { buildAccountTemplate, buildForwarderTemplate } = await import('../src/utils/account-template.js');

/** https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/cloudformation-limits.html */
const LIMITS = {
  templateDescription: 1024,
  parameterDescription: 4000,
  outputDescription: 1024,
  /** Uploaded to S3 (`--s3-bucket`): the template body limit. */
  templateBytes: 1_000_000,
};

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'templates');
const TEMPLATES = readdirSync(dir).filter((f) => f.endsWith('.json'));

const bytes = (s: string) => Buffer.byteLength(s, 'utf-8');

/** Every description over its limit, as `<where> (<bytes> > <limit>)`. */
function overLimit(tpl: Record<string, any>): string[] {
  const over: string[] = [];
  const check = (where: string, text: unknown, limit: number) => {
    if (typeof text === 'string' && bytes(text) > limit) over.push(`${where} (${bytes(text)} > ${limit})`);
  };
  check('Description', tpl.Description, LIMITS.templateDescription);
  for (const [k, p] of Object.entries<any>(tpl.Parameters ?? {})) check(`Parameters.${k}`, p?.Description, LIMITS.parameterDescription);
  for (const [k, o] of Object.entries<any>(tpl.Outputs ?? {})) check(`Outputs.${k}`, o?.Description, LIMITS.outputDescription);
  if (bytes(JSON.stringify(tpl)) > LIMITS.templateBytes) over.push(`template body (${bytes(JSON.stringify(tpl))} > ${LIMITS.templateBytes})`);
  return over;
}

describe('CloudFormation limits', () => {
  it('finds the customer-account templates', () => {
    expect(TEMPLATES).toEqual(expect.arrayContaining(['account-stack.json', 'forwarder-stack.json']));
  });

  it.each(TEMPLATES)('%s: every description and the body are within CloudFormation limits', (f) => {
    expect(overLimit(JSON.parse(readFileSync(join(dir, f), 'utf-8')))).toEqual([]);
  });

  it('the rendered account and forwarder templates stay within the limits (many regions and prefixes)', () => {
    const regions = ['us-east-1', 'us-east-2', 'us-west-2', 'eu-west-1', 'eu-west-2', 'eu-central-1', 'ap-southeast-2', 'ap-northeast-1'];
    const prefixes = Array.from({ length: 20 }, (_, i) => `team-${i}-`);
    expect(overLimit(buildAccountTemplate({ regions, prefixes }))).toEqual([]);
    expect(overLimit(buildForwarderTemplate(prefixes))).toEqual([]);
  });

  it('reports an over-long description (the check itself works)', () => {
    expect(overLimit({ Description: 'x'.repeat(1025) })).toEqual(['Description (1025 > 1024)']);
  });
});
