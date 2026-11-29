// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from '@jest/globals';
import { defaultPipelineName, pipelineStackName } from '../src/config/cli.constants.js';
import { checkLocalSpecIdentity, pipelineExportIdentity } from '../src/utils/local-spec-identity.js';

const PIPELINE = {
  id: '11111111-2222-3333-4444-555555555555',
  project: 'web',
  organization: 'acme',
  props: { project: 'web', organization: 'acme' },
};

describe('the pipeline export carries its identity', () => {
  it('records the pipeline id and the names it deploys as', () => {
    expect(pipelineExportIdentity(PIPELINE)).toEqual({
      pipelineId: PIPELINE.id,
      pipelineName: defaultPipelineName('acme', 'web'),
      stackName: pipelineStackName('web', 'acme'),
    });
  });
});

describe('deploy --local-spec identity check', () => {
  const exported = { ...PIPELINE, identity: pipelineExportIdentity(PIPELINE) };

  it('passes an unedited export', () => {
    expect(checkLocalSpecIdentity(exported, false)).toEqual({ warnings: [] });
  });

  it('refuses a spec whose project was edited (the names it would deploy differ)', () => {
    const edited = { ...exported, props: { ...exported.props, project: 'web2' } };
    expect(() => checkLocalSpecIdentity(edited, false)).toThrow(/web2-acme.*web-acme|--allow-identity-change/s);
  });

  it('refuses a spec whose organization was edited', () => {
    const edited = { ...exported, props: { ...exported.props, organization: 'other' } };
    expect(() => checkLocalSpecIdentity(edited, false)).toThrow(/--allow-identity-change/);
  });

  it('refuses a spec re-pointed at another pipeline id', () => {
    expect(() => checkLocalSpecIdentity({ ...exported, id: 'other-id' }, false)).toThrow(/pipeline id/i);
  });

  it('with --allow-identity-change deploys an edited spec, warning that runners cannot operate it', () => {
    const edited = { ...exported, props: { ...exported.props, project: 'web2' } };
    const { warnings } = checkLocalSpecIdentity(edited, true);
    expect(warnings.join(' ')).toMatch(/pipeline runners/i);
  });

  it('refuses a spec with no identity block, saying how to export one', () => {
    expect(() => checkLocalSpecIdentity(PIPELINE, false)).toThrow(/pipeline-manager pipeline get --id <pipeline-id> --output pipeline\.json/);
  });

  it('with --allow-identity-change deploys a hand-written spec, warning', () => {
    expect(checkLocalSpecIdentity(PIPELINE, true).warnings.join(' ')).toMatch(/no identity block/i);
  });
});
