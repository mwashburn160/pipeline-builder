// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The builder's row editors (env vars, string lists, vars, metadata, VPC tags,
 * extra input artifacts) and the private-repo token: every control has an
 * accessible name — a placeholder is not a label, and a row of "KEY" / "value"
 * boxes is unusable with a screen reader. A FormField-wrapped combobox is
 * labelled by that field.
 */

import { describe, it, expect, jest } from '@jest/globals';
import { render, screen, fireEvent } from '@testing-library/react';
import type { AnyFn } from './helpers/mock-fn';

const sourceOptions = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({ __esModule: true, default: { getSourceOptions: (...a: unknown[]) => sourceOptions(...a) } }));
import EnvEditor from '@/components/pipeline/editors/EnvEditor';
import StringArrayEditor from '@/components/pipeline/editors/StringArrayEditor';
import VarsEditor from '@/components/pipeline/editors/VarsEditor';
import MetadataEditor from '@/components/pipeline/editors/MetadataEditor';
import NetworkConfigEditor from '@/components/pipeline/editors/NetworkConfigEditor';
import ArtifactKeyCombobox from '@/components/pipeline/editors/ArtifactKeyCombobox';
import { RepoReadPrompt } from '@/components/pipeline/RepoReadPrompt';
import { JsonPreviewPanel } from '@/components/pipeline/JsonPreviewPanel';
import { SourceConnectionPicker } from '@/components/pipeline/SourceConnectionPicker';
import { FormField } from '@/components/ui/FormField';
import { createInitialFormState } from '@/types/form-types';

const noop = () => undefined;

function expectAllNamed() {
  const controls = [...screen.queryAllByRole('textbox'), ...screen.queryAllByRole('combobox'), ...screen.queryAllByRole('spinbutton')];
  expect(controls.length).toBeGreaterThan(0);
  for (const c of controls) expect(c).toHaveAccessibleName();
}

describe('row editors name every control', () => {
  it('EnvEditor', () => {
    render(<EnvEditor value={[{ key: 'A', value: '1' }]} onChange={noop} />);
    expectAllNamed();
    expect(screen.getByRole('textbox', { name: 'Variable 1 name' })).toHaveValue('A');
    expect(screen.getByRole('textbox', { name: 'Variable 1 value' })).toHaveValue('1');
  });

  it('StringArrayEditor (named after its label)', () => {
    render(<StringArrayEditor label="Subnet IDs *" value={['subnet-1']} onChange={noop} />);
    expectAllNamed();
    expect(screen.getByRole('textbox', { name: 'Subnet IDs 1' })).toHaveValue('subnet-1');
  });

  it('VarsEditor', () => {
    render(<VarsEditor value={[{ key: 'orgId', value: 'x', type: 'string' }]} onChange={noop} />);
    expectAllNamed();
    expect(screen.getByRole('textbox', { name: 'Variable 1 name' })).toHaveValue('orgId');
    expect(screen.getByRole('combobox', { name: 'Variable 1 type' })).toHaveValue('string');
  });

  it('MetadataEditor', () => {
    render(<MetadataEditor value={[{ key: 'k', value: 'v', type: 'string' }]} onChange={noop} />);
    expectAllNamed();
    expect(screen.getByRole('textbox', { name: 'Metadata 1 value' })).toHaveValue('v');
  });

  it('NetworkConfigEditor tag rows', () => {
    const network = { ...createInitialFormState().synth.network, tags: [{ key: 'Name', value: 'main' }] };
    render(<NetworkConfigEditor networkType="vpcLookup" network={network} onTypeChange={noop} onNetworkChange={noop} />);
    expectAllNamed();
    expect(screen.getByRole('textbox', { name: 'Tag 1 key' })).toHaveValue('Name');
  });

  it('ArtifactKeyCombobox: labelled by its FormField, or by an explicit aria-label', () => {
    render(
      <>
        <FormField label="Primary input artifact"><ArtifactKeyCombobox value="" onChange={noop} options={[]} /></FormField>
        <ArtifactKeyCombobox value="" onChange={noop} options={[]} aria-label="Input artifact 1 key" />
      </>,
    );
    expect(screen.getByLabelText('Primary input artifact')).toHaveAttribute('type', 'text');
    expect(screen.getByLabelText('Input artifact 1 key')).toHaveAttribute('type', 'text');
  });

  it('RepoReadPrompt token', () => {
    const { container } = render(<RepoReadPrompt block={{ kind: 'not_accessible' }} storedToken={null} offerStoredAndSkip mode="token" token="" onModeChange={noop} onTokenChange={noop} />);
    const token = container.querySelector('input[type="password"]');
    expect(token).toHaveAccessibleName('Personal access token');
  });

  it('SourceConnectionPicker: the choice and the paste field are named', async () => {
    const arn = 'arn:aws:codeconnections:us-east-1:123456789012:connection/a';
    sourceOptions.mockResolvedValue({ success: true, data: {
      available: true, runnerId: 'r1', region: 'us-east-1', runnerAccountId: '123456789012', truncated: false, lastUsedConnectionArn: null,
      connections: [{ arn, name: 'a', providerType: 'GitHub', status: 'AVAILABLE' }, { arn: `${arn}b`, name: 'b', providerType: 'GitHub', status: 'AVAILABLE' }], githubToken: null,
    } });
    render(<SourceConnectionPicker gitUrl="https://github.com/acme/web" value={{ type: 'codestar', connectionArn: '' }} onChange={noop} />);
    fireEvent.change(await screen.findByRole('combobox', { name: 'Source connection *' }), { target: { value: '__paste__' } });
    expect(screen.getByRole('textbox', { name: 'Connection ARN *' })).toBeInTheDocument();
  });

  it('JsonPreviewPanel: the editable JSON box is named', () => {
    const preview = { open: true, json: '{}', error: null, setJson: noop, close: noop, apply: noop } as unknown as Parameters<typeof JsonPreviewPanel>[0]['preview'];
    render(<JsonPreviewPanel preview={preview} edit={{ subject: 'pipeline' }} />);
    expect(screen.getByRole('textbox', { name: 'Pipeline props (JSON)' })).toHaveValue('{}');
  });
});
