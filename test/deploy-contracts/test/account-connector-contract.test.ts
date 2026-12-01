// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The account connector's stack (packages/pipeline-manager/src/templates/
 * account-stack.json) as a whole — cfn-lint is not part of this toolchain, so
 * the structural checks are here:
 *  - every EnableRunner x EnableReporting x EnableDeploy combination (and each
 *    entry point) RENDERS: no Ref / GetAtt / DependsOn / output names a resource
 *    the same combination leaves out;
 *  - EVERY role (and the forwarder's) takes the one permissions boundary;
 *  - both reporting queues are encrypted, the event queue takes TLS only and only
 *    the rule may send to it;
 *  - a stack with the runner must carry its connector id (a CloudFormation Rule);
 *  - every resource name carries the NameSuffix (or the connector id itself).
 */

import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from '@jest/globals';
import { REPO_ROOT } from '../src/index.js';

type Doc = any;
const load = (f: string): Doc => JSON.parse(readFileSync(join(REPO_ROOT, 'packages/pipeline-manager/src/templates', f), 'utf-8'));
const tpl = load('account-stack.json');
const fwd = load('forwarder-stack.json');

/** Evaluate a condition expression against parameter values. */
function evalCond(expr: Doc, params: Record<string, string>, conds: Record<string, Doc>): boolean {
  if (expr.Condition) return evalCond(conds[expr.Condition], params, conds);
  if (expr['Fn::Equals']) {
    const [a, b] = expr['Fn::Equals'].map((x: Doc) => (x?.Ref ? params[x.Ref] ?? '' : x));
    return String(a) === String(b);
  }
  if (expr['Fn::Not']) return !evalCond(expr['Fn::Not'][0], params, conds);
  if (expr['Fn::And']) return expr['Fn::And'].every((x: Doc) => evalCond(x, params, conds));
  if (expr['Fn::Or']) return expr['Fn::Or'].some((x: Doc) => evalCond(x, params, conds));
  throw new Error(`unknown condition ${JSON.stringify(expr)}`);
}

/** Every resource a value references (Ref / GetAtt / Sub ${X} / DependsOn), skipping the branch an Fn::If drops. */
function refs(node: Doc, on: (c: string) => boolean, out: Set<string>): Set<string> {
  if (Array.isArray(node)) { node.forEach((n) => refs(n, on, out)); return out; }
  if (!node || typeof node !== 'object') return out;
  if (node['Fn::If']) { const [c, a, b] = node['Fn::If']; return refs(on(c) ? a : b, on, out); }
  if (node.Ref) out.add(node.Ref);
  if (node['Fn::GetAtt']) out.add(node['Fn::GetAtt'][0]);
  if (node['Fn::Sub']) {
    const s = Array.isArray(node['Fn::Sub']) ? node['Fn::Sub'][0] : node['Fn::Sub'];
    for (const m of String(s).matchAll(/\$\{([A-Za-z0-9]+)(?:\.[A-Za-z]+)?\}/g)) out.add(m[1]!);
  }
  for (const [k, v] of Object.entries(node)) if (k !== 'Fn::If') refs(v, on, out);
  return out;
}

const combos: Array<Record<string, string>> = [];
for (const EnableRunner of ['true', 'false']) {
  for (const EnableReporting of ['true', 'false']) {
    for (const EnableDeploy of ['true', 'false']) {
      for (const EntryPoint of ['function-url', 'api-gateway']) {
        for (const RenewSecretNames of ['', 'pipeline-builder/o/platform']) {combos.push({ EnableRunner, EnableReporting, EnableDeploy, EntryPoint, RenewSecretNames, EnableWaf: 'true', PermissionsBoundaryArn: '', DoraEnabled: 'false' });}
      }
    }
  }
}

describe('account-stack.json renders in every combination', () => {
  it.each(combos.map((c) => [JSON.stringify(c), c] as [string, Record<string, string>]))('%s', (_name, params) => {
    const conds = tpl.Conditions;
    const on = (c: string) => evalCond(conds[c], params as Record<string, string>, conds);
    const present = new Set(Object.entries(tpl.Resources).filter(([, r]: [string, Doc]) => !r.Condition || on(r.Condition)).map(([k]) => k));
    const known = new Set([...present, ...Object.keys(tpl.Parameters), 'AWS']);
    for (const name of present) {
      const r = tpl.Resources[name];
      const used = refs({ ...r.Properties, DependsOn: r.DependsOn ? [].concat(r.DependsOn).map((d: string) => ({ Ref: d })) : [] }, on, new Set());
      for (const ref of used) if (!ref.startsWith('AWS')) expect([name, ref, known.has(ref)]).toEqual([name, ref, true]);
    }
    for (const [name, o] of Object.entries(tpl.Outputs) as Array<[string, Doc]>) {
      if (o.Condition && !on(o.Condition)) continue;
      for (const ref of refs(o.Value, on, new Set())) if (!ref.startsWith('AWS')) expect([name, ref, known.has(ref)]).toEqual([name, ref, true]);
    }
    // The runner, reporting and renewal parts appear exactly when switched on.
    expect(present.has('RunnerFunction')).toBe(params.EnableRunner === 'true');
    expect(present.has('EventsFunction')).toBe(params.EnableReporting === 'true');
    expect(present.has('DeployProject')).toBe(params.EnableRunner === 'true' && params.EnableDeploy === 'true');
    expect(present.has('RenewFunction')).toBe(params.RenewSecretNames !== '');
    // Every Lambda the combination creates runs on Graviton (arm64): the handlers
    // are pure-JS bundles, and arm64 is the cheaper Lambda compute.
    for (const name of present) {
      const r = tpl.Resources[name];
      if (r.Type === 'AWS::Lambda::Function') expect([name, r.Properties.Architectures]).toEqual([name, ['arm64']]);
    }
  });
});

describe('account connector stack: safety', () => {
  it('every role takes the one permissions boundary (and the forwarder\'s)', () => {
    const roles = [...Object.values(tpl.Resources), ...Object.values(fwd.Resources)].filter((r: Doc) => r.Type === 'AWS::IAM::Role') as Doc[];
    expect(roles.length).toBeGreaterThanOrEqual(6);
    for (const r of roles) expect(r.Properties.PermissionsBoundary).toEqual({ 'Fn::If': ['HasPermissionsBoundary', { Ref: 'PermissionsBoundaryArn' }, { Ref: 'AWS::NoValue' }] });
  });

  it('both queues are encrypted; the event queue takes TLS only, and only the reporting rule may send to it', () => {
    expect(tpl.Resources.EventQueue.Properties.SqsManagedSseEnabled).toBe(true);
    expect(tpl.Resources.EventDeadLetterQueue.Properties.SqsManagedSseEnabled).toBe(true);
    const [allow, tls] = tpl.Resources.EventQueuePolicy.Properties.PolicyDocument.Statement;
    expect(allow).toMatchObject({ Principal: { Service: 'events.amazonaws.com' }, Action: 'sqs:SendMessage', Condition: { ArnEquals: { 'aws:SourceArn': { 'Fn::GetAtt': ['EventRule', 'Arn'] } } } });
    expect(tls).toMatchObject({ Effect: 'Deny', Condition: { Bool: { 'aws:SecureTransport': 'false' } } });
  });

  it('a stack with the runner is bound to its connector id (a CloudFormation Rule)', () => {
    expect(tpl.Rules.RunnerNeedsItsId.RuleCondition).toEqual({ 'Fn::Equals': [{ Ref: 'EnableRunner' }, 'true'] });
  });

  it('every named resource carries the NameSuffix, so organizations sharing an account never collide', () => {
    const NAME_KEYS = ['RoleName', 'FunctionName', 'QueueName', 'Name', 'LogGroupName', 'ProjectName'];
    for (const [id, r] of Object.entries(tpl.Resources) as Array<[string, Doc]>) {
      for (const k of NAME_KEYS) {
        const v = r.Properties?.[k];
        if (v === undefined || (typeof v === 'object' && !v['Fn::Sub'])) continue;
        // ${RunnerId} is the connector id itself (the runner-only parts): as unique as the suffix.
        expect([id, k, JSON.stringify(v)]).toEqual([id, k, expect.stringMatching(/\$\{(NameSuffix|RunnerId)\}/)]);
      }
    }
  });

  it('the forwarder may only put events on the home region\'s default bus', () => {
    expect(fwd.Resources.ForwarderRole.Properties.Policies[0].PolicyDocument.Statement).toEqual([{
      Sid: 'PutOnHomeBus',
      Effect: 'Allow',
      Action: 'events:PutEvents',
      Resource: { 'Fn::Sub': 'arn:${AWS::Partition}:events:${HomeRegion}:${AWS::AccountId}:event-bus/default' },
    }]);
  });
});
