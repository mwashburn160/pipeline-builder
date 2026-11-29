// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The pipeline-name placeholder previews the server's derivation
 * (`defaultPipelineName`): the organization segment keeps its hyphens (a team
 * identity `acme-frontend`), the project's `-` becomes `_` without a hash, and
 * only a character outside letters, digits and `-` adds the hash the browser
 * does not compute, shown as `-…`.
 */

import { describe, it, expect } from '@jest/globals';
import { derivedPipelineNamePreview } from '@/lib/pipeline-naming';

describe('derivedPipelineNamePreview', () => {
  it('keeps the organization identity\'s hyphens', () => {
    expect(derivedPipelineNamePreview('acme-frontend', 'web')).toBe('acme-frontend-web-pipeline');
  });

  it('maps a project\'s hyphen to `_` with no hash (a clean name)', () => {
    expect(derivedPipelineNamePreview('acme', 'spring-boot')).toBe('acme-spring_boot-pipeline');
  });

  it('marks the hash only for a character outside letters, digits and `-`', () => {
    expect(derivedPipelineNamePreview('acme', 'spring_boot')).toBe('acme-spring_boot-pipeline-…');
    expect(derivedPipelineNamePreview('acme', 'my.app')).toBe('acme-my_app-pipeline-…');
  });

  it('lowercases, and says what it derives from when a part is missing', () => {
    expect(derivedPipelineNamePreview('acme', 'Web')).toBe('acme-web-pipeline');
    expect(derivedPipelineNamePreview('', 'web')).toBe('Derived from organization + project');
  });
});
