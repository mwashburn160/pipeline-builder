// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The create review's edits to a draft's SOURCE (`props.synth.source`), made
 * without a regeneration: the Source connection, the Branch and Run on push.
 * A from-URL generation always answers with the repository's CodeConnections
 * (`codestar`) source; the review's Source connection picker either names its
 * connection, or switches it to a token-less `github` source that reads the
 * org's stored GitHub token (the pipeline service refuses a codestar source
 * without a connection).
 *
 * Also the browse URL the Ask-agent path carries a branch / subdirectory in:
 * the agent's tool forwards only the URL, and the pipeline service reads the
 * branch and directory back out of it. Free of React and of the api client.
 */

import { GIT_PROVIDERS, providerForHost } from '@pipeline-builder/api-core/pipeline-source';
import type { BuilderProps } from '@/types';

/** A draft's source, as the review reads it. */
export interface DraftSource {
  type: string;
  options: Record<string, unknown>;
}

/**
 * How the source reads the repository: a CodeConnections connection (`codestar`,
 * '' = none chosen yet), or the org's stored GitHub token (`github`, no token in
 * the config — the deploy picks the secret).
 */
export type SourcePick = { type: 'codestar'; connectionArn: string } | { type: 'github' };

/** What the review overrides on the generated source; absent = keep. */
export interface SourceOverrides {
  /** The source's kind and connection. Switches a codestar / github source only; s3 and codecommit are left alone. */
  source?: SourcePick;
  branch?: string;
  /** true → trigger AUTO (a run on every push), false → NONE. */
  runOnPush?: boolean;
}

/** The draft's `synth.source`, or null when it has none. */
export function draftSource(props: BuilderProps | null | undefined): DraftSource | null {
  const source = (props?.synth as { source?: unknown } | undefined)?.source;
  if (!source || typeof source !== 'object' || Array.isArray(source)) return null;
  const { type, options } = source as { type?: unknown; options?: unknown };
  if (typeof type !== 'string') return null;
  return { type, options: options && typeof options === 'object' && !Array.isArray(options) ? options as Record<string, unknown> : {} };
}

/** The options a switched source keeps: what both kinds share (the rest — a token, codeBuildCloneOutput — belongs to one kind). */
const SHARED_OPTIONS = ['repo', 'branch', 'trigger', 'schedule'] as const;

/** `props` with its source's kind / connection / branch / trigger replaced as given (a copy). */
export function applySourceOverrides(props: BuilderProps, overrides: SourceOverrides): BuilderProps {
  const source = draftSource(props);
  if (!source) return props;
  const switchable = source.type === 'codestar' || source.type === 'github';
  const pick = switchable ? overrides.source : undefined;
  const type = pick?.type ?? source.type;
  let options: Record<string, unknown> = { ...source.options };
  if (pick && pick.type !== source.type) {
    options = Object.fromEntries(SHARED_OPTIONS.filter((k) => source.options[k] !== undefined).map((k) => [k, source.options[k]]));
  }
  if (overrides.branch !== undefined && overrides.branch.trim()) options.branch = overrides.branch.trim();
  if (overrides.runOnPush !== undefined) options.trigger = overrides.runOnPush ? 'AUTO' : 'NONE';
  if (pick?.type === 'codestar') {
    const arn = pick.connectionArn.trim();
    if (arn) options.connectionArn = arn;
    else delete options.connectionArn;
  }
  return { ...props, synth: { ...props.synth, source: { type, options } } };
}

/** The repository URL without any browse path (`/tree/…`, `/-/tree/…`, `/src/…`) or `.git`, as https. */
function repositoryUrl(gitUrl: string): { host: string; path: string } | null {
  const trimmed = gitUrl.trim();
  const ssh = /^(?:ssh:\/\/)?git@([^:/]+)[:/](.+?)(?:\.git)?\/?$/.exec(trimmed);
  if (ssh) return { host: ssh[1]!, path: ssh[2]! };
  try {
    const url = new URL(trimmed);
    let path = url.pathname.replace(/^\//, '').replace(/\/$/, '').replace(/\.git$/, '');
    const browse = providerForHost(url.hostname) === 'bitbucket'
      ? /^(.+?)\/src\/.*$/.exec(path)
      : /^(.+?)(?:\/-)?\/(?:tree|blob)\/.*$/.exec(path);
    if (browse) path = browse[1]!;
    return { host: url.hostname, path };
  } catch {
    return null;
  }
}

/**
 * The browse URL naming `branch` (and `subdirectory`) of the repository at
 * `gitUrl` — GitLab `/-/tree/`, Bitbucket `/src/`, else `/tree/`. The URL as
 * typed when there is no branch to name, or it does not parse.
 */
export function browseUrl(gitUrl: string, branch: string, subdirectory: string): string {
  const repo = branch.trim() ? repositoryUrl(gitUrl) : null;
  if (!repo) return gitUrl.trim();
  const marker = GIT_PROVIDERS[providerForHost(repo.host)].browse;
  // The server reads the ref as the FIRST segment after the marker and decodes
  // each segment, so a branch holding `/` (`feature/login`) must travel as one
  // encoded segment — raw, its tail would be read as the directory.
  const dir = subdirectory.split('/').map((p) => p.trim()).filter(Boolean).map(encodeURIComponent).join('/');
  return `https://${repo.host}/${repo.path}/${marker}/${encodeURIComponent(branch.trim())}${dir ? `/${dir}` : ''}`;
}
