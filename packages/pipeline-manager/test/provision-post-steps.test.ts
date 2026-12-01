// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect } from '@jest/globals';
import { resolvePostSteps, type PostStepOptions } from '../src/agent/post-steps.js';

const base: PostStepOptions = {
  target: 'docker',
  url: 'https://localhost:8443',
  enabledLoadIds: [],
  buildBootstrap: false,
  init: true,
  smokeTest: false,
  events: false,
  steps: [],
};

describe('resolvePostSteps', () => {
  it('register only by default; runs init-platform with all loads = n', () => {
    const { steps } = resolvePostSteps(base);
    expect(steps.map((s) => s.id)).toEqual(['register']);
    const reg = steps[0]!;
    expect(reg.command).toBe('./deploy/bin/init-platform.sh docker');
    expect(reg.env).toEqual({ LOAD_PLUGINS: 'n', LOAD_TEMPLATES: 'n', LOAD_COMPLIANCE: 'n' });
  });

  it('enabled loads flip the matching init-platform env to y', () => {
    const { steps } = resolvePostSteps({ ...base, enabledLoadIds: ['plugins', 'samples'] });
    const reg = steps.find((s) => s.id === 'register')!;
    expect(reg.env).toEqual({ LOAD_PLUGINS: 'y', LOAD_TEMPLATES: 'y', LOAD_COMPLIANCE: 'n' });
  });

  it('--build-bootstrap runs build-plugin-images.sh --only pipeline-bootstrap BEFORE register', () => {
    const { steps } = resolvePostSteps({ ...base, target: 'minikube', buildBootstrap: true });
    expect(steps.map((s) => s.id)).toEqual(['build-bootstrap', 'register']);
    expect(steps[0]!.command).toBe('./deploy/bin/build-plugin-images.sh --only pipeline-bootstrap');
    expect(steps[0]!.env).toEqual({ DEPLOY_TARGET: 'minikube' });
  });

  it('--init skip drops the register step', () => {
    const { steps } = resolvePostSteps({ ...base, init: false, smokeTest: true });
    expect(steps.map((s) => s.id)).toEqual(['smoke-test']);
  });

  it('ec2 --init auto drops the register step (the instance self-runs it on boot)', () => {
    const { steps, skipped } = resolvePostSteps({ ...base, target: 'ec2', url: 'https://x.example.com', autoInit: true, smokeTest: true });
    expect(steps.map((s) => s.id)).toEqual(['smoke-test']); // register not surfaced
    expect(skipped.map((s) => s.id)).not.toContain('register'); // dropped cleanly, not a "skip" warning
  });

  it('eks --init auto drops the register step (setup.sh self-runs it in its final phase)', () => {
    const { steps, skipped } = resolvePostSteps({ ...base, target: 'eks', url: 'https://x.example.com', autoInit: true, smokeTest: true });
    expect(steps.map((s) => s.id)).toEqual(['smoke-test']); // register not surfaced
    expect(skipped.map((s) => s.id)).not.toContain('register'); // dropped cleanly, not a "skip" warning
  });

  it('eks --init manual still surfaces the register step', () => {
    const { steps } = resolvePostSteps({ ...base, target: 'eks', url: 'https://x.example.com' });
    expect(steps.map((s) => s.id)).toContain('register');
    expect(steps.find((s) => s.id === 'register')!.command).toBe('./deploy/bin/init-platform.sh eks');
  });

  it('--init auto on a non-AWS target (docker/minikube) is ignored (register stays)', () => {
    const { steps } = resolvePostSteps({ ...base, target: 'docker', autoInit: true });
    expect(steps.map((s) => s.id)).toEqual(['register']);
  });

  it('orders register → smoke → events bundle (store-token ×4 → setup-account --no-runner) → custom', () => {
    const { steps } = resolvePostSteps({
      ...base,
      target: 'ec2',
      url: 'https://x.example.com',
      region: 'us-east-1',
      smokeTest: true,
      events: true,
      steps: ['echo hi'],
    });
    expect(steps.map((s) => s.id)).toEqual([
      'register', 'smoke-test', 'store-token', 'store-token-registry', 'store-token-registration', 'store-token-ingest', 'events', 'custom-1',
    ]);
    // On AWS, register is surfaced (run on the box) with the resolved URL baked in so the
    // operator copy-pastes a correct line regardless of their shell's PLATFORM_BASE_URL.
    const reg = steps.find((s) => s.id === 'register')!;
    expect(reg.command).toBe('PLATFORM_BASE_URL=https://x.example.com ./deploy/bin/init-platform.sh ec2');
    // The platform token store-token comes first (synth/deploy read it; the account
    // connector's key renewal rotates it, so no --schedule).
    const storeToken = steps.find((s) => s.id === 'store-token')!;
    expect(storeToken.command).toContain('store-token --region us-east-1');
    expect(storeToken.command).not.toContain('--secret-name'); // derives the pattern, never passed
    expect(storeToken.command).not.toContain('--scope'); // full-privilege, unscoped
    // Then the CI registry credential CodeBuild presents as Basic auth. Synth
    // wires `.../registry-push` into every build image unconditionally, so this
    // step is not optional on AWS.
    const storeTokenRegistry = steps.find((s) => s.id === 'store-token-registry')!;
    expect(storeTokenRegistry.command).toContain('store-token --scope registry:push --region us-east-1');
    // Then the dedicated reporting-ingest (scoped) key — the ingest endpoint
    // requires the `reporting:ingest` scope. It must precede setup-account, which
    // refuses reporting without it.
    // The pipeline-registration key: the platform key cannot register a
    // deployed pipeline (`pipeline deploy --store-tokens` warns and skips), and
    // event ingest attributes events to an org through that registry — so a
    // provisioned org whose bundle lacked it deployed pipelines nothing counted.
    const storeTokenRegistration = steps.find((s) => s.id === 'store-token-registration')!;
    expect(storeTokenRegistration.command).toContain('store-token --scope pipeline_registry:write --region us-east-1');
    const storeTokenIngest = steps.find((s) => s.id === 'store-token-ingest')!;
    expect(storeTokenIngest.command).toContain('store-token --scope reporting:ingest --region us-east-1');
    // The account connector without a runner: reporting (the events Lambda reads the
    // scoped secret, else every ingest 403s) and the key renewal of every credential above.
    const events = steps.find((s) => s.id === 'events')!;
    expect(events.command).toContain('setup-account --no-runner --region us-east-1');
    expect(events.command).not.toContain('--secret-name');
    for (const s of steps) expect(s.command).not.toContain('--schedule');
  });

  it('events is skipped (not silently dropped) on non-AWS targets', () => {
    const { steps, skipped } = resolvePostSteps({ ...base, events: true });
    expect(steps.map((s) => s.id)).not.toContain('events');
    expect(skipped.map((s) => s.id)).toContain('events');
  });

  it('smoke-test is skipped when there is no platform URL', () => {
    const { steps, skipped } = resolvePostSteps({ ...base, url: null, init: false, smokeTest: true });
    expect(steps).toHaveLength(0);
    expect(skipped.map((s) => s.id)).toContain('smoke-test');
  });
});
