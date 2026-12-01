// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect } from '@jest/globals';

import { AIGenerateBodySchema, AIGenerateFromUrlBodySchema, AnalyzeFromUrlBodySchema, PluginDeployGeneratedSchema } from '../src/validation/ai-schemas.js';

describe('AIGenerateBodySchema', () => {
  const validBody = {
    prompt: 'Build a Node.js pipeline with testing',
    provider: 'anthropic',
    model: 'claude-sonnet-5',
  };

  it('accepts a valid body', () => {
    const result = AIGenerateBodySchema.safeParse(validBody);
    expect(result.success).toBe(true);
  });

  it('accepts body with optional apiKey', () => {
    const result = AIGenerateBodySchema.safeParse({ ...validBody, apiKey: 'sk-123' });
    expect(result.success).toBe(true);
  });

  it('rejects empty prompt', () => {
    const result = AIGenerateBodySchema.safeParse({ ...validBody, prompt: '' });
    expect(result.success).toBe(false);
  });

  it('rejects prompt exceeding 5000 characters', () => {
    const result = AIGenerateBodySchema.safeParse({ ...validBody, prompt: 'x'.repeat(5001) });
    expect(result.success).toBe(false);
  });

  it('accepts prompt at exactly 5000 characters', () => {
    const result = AIGenerateBodySchema.safeParse({ ...validBody, prompt: 'x'.repeat(5000) });
    expect(result.success).toBe(true);
  });

  it('rejects missing provider', () => {
    const result = AIGenerateBodySchema.safeParse({ prompt: 'test', model: 'gpt-5.6-sol' });
    expect(result.success).toBe(false);
  });

  it('rejects missing model', () => {
    const result = AIGenerateBodySchema.safeParse({ prompt: 'test', provider: 'openai' });
    expect(result.success).toBe(false);
  });

  it('rejects empty apiKey', () => {
    const result = AIGenerateBodySchema.safeParse({ ...validBody, apiKey: '' });
    expect(result.success).toBe(false);
  });
});

describe('PluginDeployGeneratedSchema', () => {
  const validBody = {
    name: 'python-linter',
    version: '1.0.0',
    commands: ['pylint src/'],
    dockerfile: 'FROM python:3.12\nRUN pip install pylint',
  };

  it.each([
    ['uppercase', 'Python-Linter'],
    ['a path separator', 'org/linter'],
    ['CR/LF injection', 'linter\r\nX-Injected: 1'],
    ['over 64 characters', 'a'.repeat(65)],
  ])('refuses a name with %s (PLUGIN_NAME_PATTERN, max 64)', (_label, name) => {
    expect(PluginDeployGeneratedSchema.safeParse({ ...validBody, name }).success).toBe(false);
  });

  it('accepts a 64-character name', () => {
    expect(PluginDeployGeneratedSchema.safeParse({ ...validBody, name: 'a'.repeat(64) }).success).toBe(true);
  });

  it.each(['1.0', 'latest', '1.0.0\n', 'v1.0.0', `1.0.0-${'a'.repeat(50)}`])('refuses a non-semver (or over-long) version %j', (version) => {
    expect(PluginDeployGeneratedSchema.safeParse({ ...validBody, version }).success).toBe(false);
  });

  it('accepts a semver version with prerelease and build metadata', () => {
    expect(PluginDeployGeneratedSchema.safeParse({ ...validBody, version: '1.2.3-beta.1+build.5' }).success).toBe(true);
  });

  it('accepts a valid body', () => {
    const result = PluginDeployGeneratedSchema.safeParse(validBody);
    expect(result.success).toBe(true);
  });

  it('applies default pluginType', () => {
    const result = PluginDeployGeneratedSchema.parse(validBody);
    expect(result.pluginType).toBe('CodeBuildStep');
  });

  it('applies default computeType', () => {
    const result = PluginDeployGeneratedSchema.parse(validBody);
    expect(result.computeType).toBe('MEDIUM');
  });

  it('applies default visibility', () => {
    const result = PluginDeployGeneratedSchema.parse(validBody);
    expect(result.visibility).toBe('private');
  });

  it('requires at least one command', () => {
    const result = PluginDeployGeneratedSchema.safeParse({ ...validBody, commands: [] });
    expect(result.success).toBe(false);
  });

  it('rejects missing name', () => {
    const { name: _, ...rest } = validBody;
    const result = PluginDeployGeneratedSchema.safeParse(rest);
    expect(result.success).toBe(false);
  });

  it('rejects missing version', () => {
    const { version: _, ...rest } = validBody;
    const result = PluginDeployGeneratedSchema.safeParse(rest);
    expect(result.success).toBe(false);
  });

  it('rejects missing dockerfile', () => {
    const { dockerfile: _, ...rest } = validBody;
    const result = PluginDeployGeneratedSchema.safeParse(rest);
    expect(result.success).toBe(false);
  });

  it('accepts optional fields', () => {
    const result = PluginDeployGeneratedSchema.safeParse({
      ...validBody,
      description: 'A linter plugin',
      keywords: ['python', 'lint'],
      env: { PYTHON_VERSION: '3.12' },
      buildArgs: { PIP_NO_CACHE_DIR: '1' },
      primaryOutputDirectory: './reports',
      installCommands: ['pip install -r requirements.txt'],
    });
    expect(result.success).toBe(true);
  });
});

describe('from-URL bodies: branch, subdirectory, runOnPush, connectionArn', () => {
  const base = { gitUrl: 'https://github.com/acme/app', provider: 'anthropic', model: 'm' };
  const ARN = 'arn:aws:codeconnections:us-east-1:123456789012:connection/abc-123';

  it('accepts a safe branch, a relative subdirectory, runOnPush and a connection ARN', () => {
    const parsed = AIGenerateFromUrlBodySchema.parse({ ...base, branch: 'release/1.2', subdirectory: 'services/api', runOnPush: false, connectionArn: ARN });
    expect(parsed).toEqual(expect.objectContaining({ branch: 'release/1.2', subdirectory: 'services/api', runOnPush: false, connectionArn: ARN }));
    expect(AnalyzeFromUrlBodySchema.parse({ gitUrl: base.gitUrl, branch: 'main', subdirectory: '' })).toEqual(expect.objectContaining({ branch: 'main', subdirectory: '' }));
  });

  it('refuses a traversal subdirectory, an unsafe branch and a non-connection ARN', () => {
    expect(AIGenerateFromUrlBodySchema.safeParse({ ...base, subdirectory: '../etc' }).success).toBe(false);
    expect(AIGenerateFromUrlBodySchema.safeParse({ ...base, branch: 'a..b' }).success).toBe(false);
    expect(AIGenerateFromUrlBodySchema.safeParse({ ...base, connectionArn: 'arn:aws:iam::123456789012:role/x' }).success).toBe(false);
    expect(AnalyzeFromUrlBodySchema.safeParse({ gitUrl: base.gitUrl, subdirectory: '/abs' }).success).toBe(false);
  });
});

describe('from-URL bodies: a gitUrl never carries credentials', () => {
  const base = { provider: 'anthropic', model: 'm' };
  it.each([
    'https://user:ghp_secret@github.com/acme/app',
    'https://ghp_secret@github.com/acme/app',
    'ssh://user:pw@ghe.example.com/acme/app.git',
    'deploy:pw@ghe.example.com:acme/app.git',
  ])('refuses %s, naming the fix and never echoing the credential', (gitUrl) => {
    for (const result of [AIGenerateFromUrlBodySchema.safeParse({ ...base, gitUrl }), AnalyzeFromUrlBodySchema.safeParse({ gitUrl })]) {
      expect(result.success).toBe(false);
      const text = JSON.stringify(result.error?.issues);
      expect(text).toMatch(/Remove the credentials from the URL/);
      expect(text).not.toMatch(/ghp_secret|:pw@/);
    }
  });

  it.each(['git@github.com:acme/app.git', 'ssh://git@github.com/acme/app.git', 'https://github.com/acme/app'])('accepts %s (an SSH user is not a credential)', (gitUrl) => {
    expect(AIGenerateFromUrlBodySchema.safeParse({ ...base, gitUrl }).success).toBe(true);
    expect(AnalyzeFromUrlBodySchema.safeParse({ gitUrl }).success).toBe(true);
  });
});

describe('from-URL bodies: how a repository is read (repoRead, runnerId, region)', () => {
  const base = { gitUrl: 'https://github.com/acme/app', provider: 'anthropic', model: 'm' };
  const RUNNER = '7c9e6679-7425-40de-944b-e07fc1f90ae7';

  it('accepts the stored token through a named runner and region, or skipping the read', () => {
    expect(AIGenerateFromUrlBodySchema.parse({ ...base, repoRead: 'stored_token', runnerId: RUNNER, region: 'eu-west-2' }))
      .toEqual(expect.objectContaining({ repoRead: 'stored_token', runnerId: RUNNER, region: 'eu-west-2' }));
    expect(AIGenerateFromUrlBodySchema.parse({ ...base, repoRead: 'skip' })).toEqual(expect.objectContaining({ repoRead: 'skip' }));
    expect(AnalyzeFromUrlBodySchema.parse({ gitUrl: base.gitUrl, repoRead: 'skip' })).toEqual(expect.objectContaining({ repoRead: 'skip' }));
  });

  it('refuses another read mode, a malformed runner or region, and a pasted token with another mode', () => {
    expect(AIGenerateFromUrlBodySchema.safeParse({ ...base, repoRead: 'anonymous' }).success).toBe(false);
    expect(AIGenerateFromUrlBodySchema.safeParse({ ...base, repoRead: 'stored_token', runnerId: 'r1' }).success).toBe(false);
    expect(AIGenerateFromUrlBodySchema.safeParse({ ...base, repoRead: 'stored_token', region: 'Mars' }).success).toBe(false);
    expect(AIGenerateFromUrlBodySchema.safeParse({ ...base, repoRead: 'skip', repoToken: 'ghp_x' }).success).toBe(false);
  });
});

describe('repoRead: connection', () => {
  const ARN = 'arn:aws:codeconnections:eu-west-2:123456789012:connection/0a1b2c3d-4e5f-6789-abcd-ef0123456789';
  const gen = (extra: Record<string, unknown>) => AIGenerateFromUrlBodySchema.safeParse({ gitUrl: 'https://gitlab.com/g/r', provider: 'p', model: 'm', ...extra });
  const analyze = (extra: Record<string, unknown>) => AnalyzeFromUrlBodySchema.safeParse({ gitUrl: 'https://gitlab.com/g/r', ...extra });

  it('reads through the named connection, on both from-URL bodies', () => {
    expect(gen({ repoRead: 'connection', connectionArn: ARN }).success).toBe(true);
    expect(analyze({ repoRead: 'connection', connectionArn: ARN }).success).toBe(true);
  });

  it('needs the connection to read through', () => {
    for (const r of [gen({ repoRead: 'connection' }), analyze({ repoRead: 'connection' })]) {
      expect(r.success).toBe(false);
      expect(JSON.stringify(r.error?.issues)).toMatch(/connectionArn/);
    }
  });

  it('is answered REPOSITORY_CONNECTION_READ_FAILED (409) when it can\'t', async () => {
    const { ErrorCode, ErrorCodeStatus } = await import('../src/types/error-codes.js');
    expect(ErrorCode.REPOSITORY_CONNECTION_READ_FAILED).toBe('REPOSITORY_CONNECTION_READ_FAILED');
    expect(ErrorCodeStatus[ErrorCode.REPOSITORY_CONNECTION_READ_FAILED]).toBe(409);
  });
});
