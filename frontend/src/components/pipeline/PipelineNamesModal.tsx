// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useId, useRef, useState } from 'react';
import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { ErrorAlert } from '@/components/ui/ErrorAlert';

/** The project and organization a pipeline is created with. */
export interface PipelineNames { project: string; organization: string }

/**
 * The repository name in a Git URL — the default project name for a pipeline
 * generated from it. Handles https and scp-style (`git@host:owner/repo.git`)
 * URLs; '' when there is no path.
 */
export function repoNameFromGitUrl(url: string): string {
  const raw = url.trim().replace(/[?#].*$/, '');
  let path: string;
  const scpPath = /^[\w.-]+@[\w.-]+:(.+)$/.exec(raw)?.[1];
  if (scpPath !== undefined) {
    path = scpPath;
  } else {
    // A bare host ("https://github.com") has no path, so no repository.
    const noScheme = raw.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
    const slash = noScheme.indexOf('/');
    path = slash < 0 ? '' : noScheme.slice(slash + 1);
  }
  const last = path.replace(/\/+$/, '').split('/').filter(Boolean).pop() ?? '';
  return last.replace(/\.git$/i, '');
}

/**
 * Asked on Create (Generate from Git) when the generated configuration has no
 * project or no organization: registering the pipeline, deploying it through a
 * pipeline runner and running it all need both, because they name its stack.
 * Opens on the defaults it is given (the repository's name, the org's name).
 */
export function PipelineNamesModal({ initial, missing, onConfirm, onCancel }: {
  initial: PipelineNames;
  /** Which names the generated configuration left blank (said in the prompt). */
  missing: Array<keyof PipelineNames>;
  onConfirm: (names: PipelineNames) => void;
  onCancel: () => void;
}) {
  const uid = useId();
  const [project, setProject] = useState(initial.project);
  const [organization, setOrganization] = useState(initial.organization);
  const [error, setError] = useState<string | null>(null);
  const firstRef = useRef<HTMLInputElement>(null);

  const confirm = () => {
    const names = { project: project.trim(), organization: organization.trim() };
    if (!names.project || !names.organization) {
      setError('Enter both a project name and an organization.');
      return;
    }
    onConfirm(names);
  };

  const which = missing.length === 2 ? 'project name or organization' : missing[0] === 'project' ? 'project name' : 'organization';

  return (
    <Modal
      title="Name the pipeline"
      onClose={onCancel}
      initialFocusRef={firstRef}
      maxWidth="max-w-md"
      footer={(
        <div className="flex items-center justify-end gap-2">
          <Button variant="secondary" onClick={onCancel}>Cancel</Button>
          <Button onClick={confirm}>Create</Button>
        </div>
      )}
    >
      <form
        className="space-y-4 text-sm"
        onSubmit={(e) => { e.preventDefault(); confirm(); }}
      >
        <p className="text-fg-muted">
          The generated configuration has no {which}. Registering, deploying and running the pipeline through a
          pipeline runner need both, so check them before it is created.
        </p>
        <div>
          <label className="label" htmlFor={`${uid}-project`}>Project name</label>
          <Input
            id={`${uid}-project`}
            ref={firstRef}
            value={project}
            onChange={(e) => { setProject(e.target.value); setError(null); }}
            placeholder="my-app"
            autoComplete="off"
          />
        </div>
        <div>
          <label className="label" htmlFor={`${uid}-organization`}>Organization</label>
          <Input
            id={`${uid}-organization`}
            value={organization}
            onChange={(e) => { setOrganization(e.target.value); setError(null); }}
            placeholder="acme"
            autoComplete="off"
          />
        </div>
        {error && <ErrorAlert message={error} />}
        {/* Enter in either field confirms. */}
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}
