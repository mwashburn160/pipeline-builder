// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useId, useRef, useState } from 'react';
import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { FormField } from '@/components/ui/FormField';
import { projectFieldError } from '@/lib/pipeline-naming';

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
 * project: registering the pipeline, deploying it through a pipeline runner and
 * running it all need one, because it names its stack. Opens on the default it
 * is given (the repository's name) and checks the project as it is typed
 * against the shared naming limits. The organization is the org's pipeline
 * identity, shown read-only: it is not a choice (the server refuses any other).
 */
export function PipelineNamesModal({ initialProject, organization, onConfirm, onCancel }: {
  initialProject: string;
  /** The org's pipeline identity (null while it loads). */
  organization: string | null;
  onConfirm: (project: string) => void;
  onCancel: () => void;
}) {
  const uid = useId();
  const [project, setProject] = useState(initialProject);
  const [submitted, setSubmitted] = useState(false);
  const firstRef = useRef<HTMLInputElement>(null);

  const trimmed = project.trim();
  // Live once there is something to check; "required" only once Create was pressed.
  const error = trimmed || submitted ? projectFieldError(trimmed, organization) : null;

  const confirm = () => {
    setSubmitted(true);
    if (projectFieldError(trimmed, organization)) return;
    onConfirm(trimmed);
  };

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
          The generated configuration has no project name. Registering, deploying and running the pipeline through a
          pipeline runner need one, so check it before the pipeline is created.
        </p>
        <FormField label="Project name" id={`${uid}-project`} error={error ?? undefined}>
          <Input
            ref={firstRef}
            value={project}
            onChange={(e) => setProject(e.target.value)}
            placeholder="my-app"
            autoComplete="off"
          />
        </FormField>
        <FormField
          label="Organization"
          id={`${uid}-organization`}
          hint="Your organization's pipeline name. Every pipeline it creates is named after it; it can't be changed."
        >
          <Input value={organization ?? ''} readOnly placeholder="Loading…" />
        </FormField>
        {/* Enter in the field confirms. */}
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}
