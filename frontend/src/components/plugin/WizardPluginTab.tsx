import { useState, useEffect, useEffectEvent, useRef, useCallback } from 'react';
import { Rocket, Save, CheckCircle } from 'lucide-react';
import { LoadingSpinner } from '@/components/ui/Loading';
import { FormField } from '@/components/ui/FormField';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { VisibilitySelect, visibilityHint } from '@/components/ui/VisibilitySelect';
import { BuildShapeFields } from './BuildShapeFields';
import { BuildCostHint, buildCreditsBlocked } from '@/components/ui/BuildCostHint';
import { useOwnQuota } from '@/hooks/useOwnQuota';
import type { BuildClass, BuildSize } from '@pipeline-builder/api-core/build-catalog';
import { Textarea } from '@/components/ui/Textarea';
import { Checkbox } from '@/components/ui/Checkbox';
import { Button } from '@/components/ui/Button';
import { ErrorAlert } from '@/components/ui/ErrorAlert';
import { ConcurrencyConflictAlert } from '@/components/ui/ConcurrencyConflictAlert';
import { SuccessAlert } from '@/components/ui/SuccessAlert';
import { InfoAlert } from '@/components/ui/InfoAlert';
import { useBuildStatus } from '@/hooks/useBuildStatus';
import { BuildFailureMessage } from './BuildFailureMessage';
import api from '@/lib/api';
import { isConcurrencyConflict } from '@/lib/api/concurrency';
import { listAllPlugins } from '@/lib/list-all';
import { formatError } from '@/lib/constants';
import type { Plugin, Visibility } from '@/types';
import { useUnmountedRef } from '@/hooks/useUnmountedRef';
import { useMutation } from '@/hooks/useMutation';
import { useAutoCloseTimer } from '@/hooks/useAutoCloseTimer';

/** Props for the WizardPluginTab component. */
interface WizardPluginTabProps {
  /** `plugins:publish` — required for the `public` rung of the visibility ladder. */
  canPublish: boolean;
  /** Whether the tab inputs should be disabled. */
  disabled?: boolean;
  /** Callback when a plugin is successfully created or updated. */
  onCreated: () => void;
  /** Callback to close the parent modal. */
  onClose: () => void;
  /** Told when a create (its request, then its build) starts and stops running,
   *  so the parent keeps this tab — and the build's SSE subscription — mounted. */
  onBuildingChange?: (building: boolean) => void;
}

type Mode = 'create' | 'edit';

// Build-image plugin types the create path supports (it builds a Docker image
// from the supplied Dockerfile). ManualApprovalStep needs no build → use Upload.
const PLUGIN_TYPES = ['CodeBuildStep', 'ShellStep'] as const;
const COMPUTE_TYPES = ['SMALL', 'MEDIUM', 'LARGE', 'X2_LARGE'] as const;
const FAILURE_BEHAVIORS = ['fail', 'warn', 'ignore'] as const;

// Mirror the server / CLI `plugin validate` checks so a wizard-built plugin
// can't fail once it reaches the build.
const NAME_RE = /^[a-z0-9-]+$/;
const SEMVER_RE = /^\d+\.\d+\.\d+(-[a-zA-Z0-9.-]+)?(\+[a-zA-Z0-9.-]+)?$/;

const DEFAULT_DOCKERFILE = [
  '# The base image provides the toolchain your commands need — keep it minimal and pinned.',
  'FROM alpine:3.20',
  '',
  '# TODO: install the tools your run commands invoke, e.g.:',
  '# RUN apk add --no-cache python3',
  '',
  'WORKDIR /workspace',
  '',
].join('\n');

/** Split a textarea into trimmed, non-empty lines (one command per line). */
function toLines(s: string): string[] {
  return s.split('\n').map((l) => l.trim()).filter(Boolean);
}

/** Parse `KEY=VALUE` lines into a record; ignores blank / malformed lines. */
function parseEnv(s: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of s.split('\n')) {
    const t = line.trim();
    if (!t) continue;
    const i = t.indexOf('=');
    if (i > 0) out[t.slice(0, i).trim()] = t.slice(i + 1).trim();
  }
  return out;
}

/** Render an env record back into `KEY=VALUE` lines for the textarea. */
function envToText(env?: Record<string, string>): string {
  return env ? Object.entries(env).map(([k, v]) => `${k}=${v}`).join('\n') : '';
}

/**
 * Manual, form-driven plugin builder. Two modes:
 *  - Create new  → fill the plugin spec; builds a container image via the
 *    `deployGeneratedPlugin` endpoint (same one the AI tab submits to).
 *  - Edit existing → pick a plugin from a filterable dropdown, prefill its
 *    settings, and save via `updatePlugin` (metadata/config only — name,
 *    version, and Dockerfile aren't editable without a rebuild).
 * The no-AI, no-offline-ZIP path.
 */
export default function WizardPluginTab({ canPublish, disabled, onCreated, onClose, onBuildingChange }: WizardPluginTabProps) {
  const [mode, setMode] = useState<Mode>('create');

  // Shared spec fields.
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [version, setVersion] = useState('1.0.0');
  const [pluginType, setPluginType] = useState<string>('CodeBuildStep');
  const [computeType, setComputeType] = useState<string>('MEDIUM');
  const [keywords, setKeywords] = useState('');
  const [primaryOutputDirectory, setPrimaryOutputDirectory] = useState('');
  const [installCommands, setInstallCommands] = useState('');
  const [commands, setCommands] = useState('');
  const [envText, setEnvText] = useState('');
  const [dockerfile, setDockerfile] = useState(DEFAULT_DOCKERFILE);
  // `org` is the backend's create default for plugins; `private` is opt-in.
  const [access, setAccess] = useState<Visibility>('org');
  // Build shape, defaulting to what every tier has.
  const [buildClass, setBuildClass] = useState<BuildClass>('standard');
  const [buildSize, setBuildSize] = useState<BuildSize>('1x');
  // Edit-only settings (not accepted by the create/build path).
  const [timeout, setTimeoutVal] = useState<string>('');
  const [failureBehavior, setFailureBehavior] = useState<string>('fail');
  const [isActive, setIsActive] = useState(true);
  const [isDefault, setIsDefault] = useState(false);

  // Edit-mode plugin picker.
  const [plugins, setPlugins] = useState<Plugin[]>([]);
  const [pluginsLoading, setPluginsLoading] = useState(false);
  const [filter, setFilter] = useState('');
  const [selectedId, setSelectedId] = useState('');
  const [prefilling, setPrefilling] = useState(false);
  /** The selected version's `updatedAt` as prefilled — sent as `expectedUpdatedAt`. */
  const [loadedUpdatedAt, setLoadedUpdatedAt] = useState<string | undefined>(undefined);
  /** A 412: the version changed since it was prefilled (optimistic concurrency). */
  const [conflict, setConflict] = useState(false);

  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  // Build queue tracking (create mode only) — same SSE flow as AI/Upload.
  const [requestId, setRequestId] = useState<string | null>(null);
  // The org's CPU-credit budget, for the pre-submit cost line and the size
  // gate. Fails open to null, so a failed read never locks a deploy the server
  // would have accepted.
  const { quota: creditQuota } = useOwnQuota('cpuCredits', requestId !== null);

  const { status: buildStatus, events, lastEvent } = useBuildStatus(requestId);
  const autoClose = useAutoCloseTimer();

  // Both writes report into the tab's one `error` banner (shared with the
  // plugin-list / prefill reads), so they hand their message to it.
  const createM = useMutation({
    fn: () => {
      const env = parseEnv(envText);
      return api.deployGeneratedPlugin({
        name: name.trim(),
        description: description.trim() || undefined,
        version: version.trim(),
        pluginType,
        computeType,
        keywords: keywords.trim() ? keywords.split(',').map((k) => k.trim()).filter(Boolean) : undefined,
        primaryOutputDirectory: primaryOutputDirectory.trim() || undefined,
        installCommands: toLines(installCommands),
        commands: toLines(commands),
        env: Object.keys(env).length ? env : undefined,
        dockerfile,
        visibility: access,
        buildClass,
        buildSize,
      });
    },
    errorFallback: 'Failed to create plugin',
    onError: (_err, message) => setError(message),
    onSuccess: (response) => {
      if (response.statusCode === 202 && response.data?.requestId) {
        setRequestId(response.data.requestId);
      } else if (response.success) {
        setSuccess(`Plugin "${name}" created successfully!`);
        onCreated();
        autoClose.schedule(onClose, 2000);
      }
    },
  });

  const saveM = useMutation({
    // `PUT /plugins/:id` accepts only descriptive + operational fields: the
    // execution contract (type, compute, env, commands, timeout, …) changes
    // only by uploading a new version, and the API refuses those keys.
    fn: async (id: string) => {
      const response = await api.updatePlugin(id, {
        description: description.trim() || undefined,
        keywords: keywords.trim() ? keywords.split(',').map((k) => k.trim()).filter(Boolean) : [],
        visibility: access,
        isActive,
        isDefault,
        // The version this edit was based on: a concurrent edit is a 412, not an overwrite.
        ...(loadedUpdatedAt ? { expectedUpdatedAt: loadedUpdatedAt } : {}),
      });
      if (!response.success) throw new Error(response.message || 'Failed to update plugin.');
      return response;
    },
    scopeKey: selectedId,
    errorFallback: 'Failed to update plugin',
    onError: (err, message) => {
      if (isConcurrencyConflict(err)) setConflict(true);
      else setError(message);
    },
    onSuccess: () => {
      setSuccess(`Plugin "${name}" updated successfully!`);
      onCreated();
      autoClose.schedule(onClose, 1500);
    },
  });

  const saving = createM.pending || saveM.pending;

  const isBuilding = requestId !== null && buildStatus === 'building';
  const isWorking = saving || isBuilding || prefilling;

  // Queueing or building: the parent must not unmount this tab (a tab switch or
  // Cancel would drop the build's progress and its completion refresh).
  const createRunning = createM.pending || isBuilding;
  const reportBuilding = useEffectEvent((building: boolean) => onBuildingChange?.(building));
  useEffect(() => { reportBuilding(createRunning); }, [createRunning]);

  const unmountedRef = useUnmountedRef();
  // Monotonic token so a slower earlier selectPlugin() response can't prefill
  // the form after a newer selection (or a mode switch) has moved on.
  const selectGenRef = useRef(0);

  // Reset the shared spec fields to their create-mode defaults. Used on mode
  // switch so returning to "Create new" after editing plugin X doesn't leave
  // X's values pre-populated in the create form.
  const resetSpec = useCallback(() => {
    setName(''); setDescription(''); setVersion('1.0.0');
    setPluginType('CodeBuildStep'); setComputeType('MEDIUM');
    setKeywords(''); setPrimaryOutputDirectory(''); setInstallCommands('');
    setCommands(''); setEnvText(''); setDockerfile(DEFAULT_DOCKERFILE);
    setAccess('org'); setTimeoutVal(''); setFailureBehavior('fail');
    setIsActive(true); setIsDefault(false); setSelectedId('');
  }, []);

  // Load the plugin list the first time Edit mode is opened.
  const loadPlugins = useCallback(async () => {
    setPluginsLoading(true);
    try {
      // Every plugin: one capped page left the rest uneditable from here.
      setPlugins(await listAllPlugins());
    } catch (err) {
      setError(formatError(err, 'Failed to load plugins'));
    } finally {
      setPluginsLoading(false);
    }
  }, []);

  // Triggered by entering Edit mode only. The list checks are an Effect Event:
  // as real deps, an org with NO plugins would re-load forever (the load ends
  // with `plugins.length === 0 && !pluginsLoading` — the very trigger).
  const loadPluginsIfNeeded = useEffectEvent(() => {
    if (plugins.length === 0 && !pluginsLoading) void loadPlugins();
  });
  useEffect(() => {
    if (mode === 'edit') loadPluginsIfNeeded();
  }, [mode]);

  // Auto-complete on successful build (create mode). Fires on the status
  // transition only; the name and callbacks are read as they are now.
  const completeBuild = useEffectEvent(() => {
    setSuccess(`Plugin "${name}" created successfully!`);
    onCreated();
    autoClose.schedule(onClose, 2000);
  });
  useEffect(() => {
    if (buildStatus === 'completed') completeBuild();
  }, [buildStatus]);

  // Prefill the form from a selected existing plugin (Edit mode).
  const selectPlugin = async (id: string) => {
    const gen = ++selectGenRef.current;
    setSelectedId(id);
    setError(null);
    setConflict(false);
    setSuccess(null);
    setLoadedUpdatedAt(undefined);
    if (!id) return;
    setPrefilling(true);
    try {
      const res = await api.getPluginById(id);
      if (unmountedRef.current || selectGenRef.current !== gen) return; // superseded / unmounted
      const p = res.success ? res.data?.plugin : undefined;
      if (!p) { setError('Could not load the selected plugin.'); return; }
      setName(p.name);
      setVersion(p.version);
      setDescription(p.description ?? '');
      setPluginType(p.pluginType);
      setComputeType(p.computeType);
      setKeywords((p.keywords ?? []).join(', '));
      setPrimaryOutputDirectory(p.primaryOutputDirectory ?? '');
      setInstallCommands((p.installCommands ?? []).join('\n'));
      setCommands((p.commands ?? []).join('\n'));
      setEnvText(envToText(p.env));
      // Keep the row's real rung — collapsing `org` to `private` here made a
      // plain metadata save silently hide the plugin from the rest of the org.
      setAccess(p.visibility);
      setTimeoutVal(p.timeout != null ? String(p.timeout) : '');
      setFailureBehavior(p.failureBehavior ?? 'fail');
      setIsActive(p.isActive);
      setIsDefault(p.isDefault);
      setLoadedUpdatedAt(p.updatedAt || undefined);
    } catch (err) {
      if (!unmountedRef.current && selectGenRef.current === gen) setError(formatError(err, 'Failed to load the selected plugin'));
    } finally {
      if (!unmountedRef.current && selectGenRef.current === gen) setPrefilling(false);
    }
  };

  const validateCreate = (): string | null => {
    const n = name.trim();
    if (!n) return 'Name is required.';
    if (!NAME_RE.test(n)) return 'Name must contain only lowercase letters, digits, and hyphens.';
    if (!SEMVER_RE.test(version.trim())) return 'Version must be a semantic version (e.g. 1.0.0).';
    if (toLines(commands).length === 0) return 'At least one run command is required.';
    if (!dockerfile.trim()) return 'A Dockerfile is required (this builds a container image for the plugin).';
    return null;
  };

  const handleCreate = async () => {
    const problem = validateCreate();
    if (problem) { setError(problem); return; }
    setError(null); setSuccess(null); setRequestId(null);
    await createM.run();
  };

  const handleSave = async () => {
    if (!selectedId) { setError('Select a plugin to edit.'); return; }
    setError(null); setConflict(false); setSuccess(null);
    await saveM.run(selectedId);
  };

  const filtered = plugins.filter((p) => {
    if (!filter.trim()) return true;
    const q = filter.trim().toLowerCase();
    return p.name.toLowerCase().includes(q)
      || (p.category ?? '').toLowerCase().includes(q)
      || (p.keywords ?? []).some((k) => k.toLowerCase().includes(q));
  });

  // Build in flight (create) — progress log is the active surface.
  if (requestId) {
    return (
      <div className="space-y-4">
        {success && (
          <div className="alert-success"><p className="flex items-center gap-2"><CheckCircle className="w-4 h-4" />{success}</p></div>
        )}
        {buildStatus === 'failed' && lastEvent && <BuildFailureMessage event={lastEvent} />}
        {buildStatus === 'failed' && (
          // The form keeps what was entered: fix it and queue the build again.
          <Button variant="secondary" onClick={() => setRequestId(null)}>Back to the form</Button>
        )}
        {events.length > 0 && (
          <div className="rounded-lg border border-default bg-canvas p-3 max-h-64 overflow-y-auto">
            <p className="text-xs font-medium text-fg-muted mb-2">Build log</p>
            {events.map((event, i) => (
              <div key={i} className={`text-xs font-mono py-0.5 ${
                event.type === 'ERROR' ? 'text-danger' :
                event.type === 'COMPLETED' ? 'text-success' :
                'text-fg-muted'
              }`}>{event.message}</div>
            ))}
            {isBuilding && (
              <div className="flex items-center gap-2 mt-1 text-xs text-brand"><LoadingSpinner size="sm" /> Building Docker image...</div>
            )}
          </div>
        )}
      </div>
    );
  }

  const editing = mode === 'edit';

  return (
    <div className="space-y-4">
      {/* Mode toggle */}
      <div className="inline-flex rounded-lg border border-default p-0.5 bg-surface-muted">
        {(['create', 'edit'] as Mode[]).map((m) => (
          <button
            key={m}
            type="button"
            aria-pressed={mode === m}
            onClick={() => { if (isWorking || mode === m) return; setMode(m); resetSpec(); setError(null); setSuccess(null); }}
            disabled={isWorking}
            className={`px-3 py-1.5 text-sm font-medium rounded-md transition-colors ${
              mode === m ? 'bg-white dark:bg-gray-700 text-fg shadow-sm' : 'text-fg-muted hover:text-fg'
            }`}
          >
            {m === 'create' ? 'Create new' : 'Edit existing'}
          </button>
        ))}
      </div>

      <p className="text-sm text-fg-muted">
        {editing
          ? 'Pick a plugin and edit its description, keywords, visibility and status.'
          : "Fill in the plugin spec and we'll build the container image and save it — no AI provider or offline packaging needed."}
      </p>

      <ErrorAlert message={error} />
      {/* Reload re-prefills the form from the latest version (this edit is discarded). */}
      <ConcurrencyConflictAlert show={conflict} onReload={() => void selectPlugin(selectedId)} reloading={prefilling} />
      <SuccessAlert message={success} />

      {/* Edit mode: filterable plugin picker */}
      {editing && (
        <div className="grid grid-cols-2 gap-4">
          <FormField label="Filter" hint="name, category, or keyword">
            <Input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Search plugins…" disabled={isWorking} />
          </FormField>
          <FormField label="Plugin" hint={pluginsLoading ? 'Loading…' : `${filtered.length} available`}>
            <Select value={selectedId} onChange={(e) => void selectPlugin(e.target.value)} disabled={isWorking || pluginsLoading}>
              <option value="">Select a plugin…</option>
              {filtered.map((p) => (
                <option key={p.id} value={p.id}>{p.name} v{p.version}{p.visibility === 'public' ? ' · public' : ''}</option>
              ))}
            </Select>
          </FormField>
        </div>
      )}

      {/* The spec form is shown for Create always, and for Edit once a plugin is selected. */}
      {(!editing || selectedId) && (
        <>
          {editing && (
            <InfoAlert message="Commands, environment, secrets and compute are the plugin's execution contract. They change only by uploading a new version." />
          )}
          <div className="grid grid-cols-2 gap-4">
            <FormField label="Name" hint={editing ? 'not editable' : 'lowercase, digits, hyphens'}>
              <Input value={name} onChange={(e) => { setName(e.target.value); setError(null); }} placeholder="my-linter" disabled={disabled || isWorking || editing} />
            </FormField>
            <FormField label="Version" hint={editing ? 'not editable' : undefined}>
              <Input value={version} onChange={(e) => setVersion(e.target.value)} placeholder="1.0.0" disabled={disabled || isWorking || editing} />
            </FormField>
          </div>

          <FormField label="Description">
            <Input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="What this plugin does" disabled={disabled || isWorking} />
          </FormField>

          <div className="grid grid-cols-2 gap-4">
            <FormField label="Plugin type">
              <Select value={pluginType} onChange={(e) => setPluginType(e.target.value)} disabled={disabled || isWorking || editing}>
                {PLUGIN_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
                {/* Preserve an existing plugin's type even if it isn't a build type we create. */}
                {editing && !PLUGIN_TYPES.includes(pluginType as (typeof PLUGIN_TYPES)[number]) && <option value={pluginType}>{pluginType}</option>}
              </Select>
            </FormField>
            <FormField label="Compute type">
              <Select value={computeType} onChange={(e) => setComputeType(e.target.value)} disabled={disabled || isWorking || editing}>
                {COMPUTE_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
              </Select>
            </FormField>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <FormField label="Keywords" hint="comma-separated (optional)">
              <Input value={keywords} onChange={(e) => setKeywords(e.target.value)} placeholder="quality, lint" disabled={disabled || isWorking} />
            </FormField>
            <FormField label="Primary output directory" hint="optional">
              <Input value={primaryOutputDirectory} onChange={(e) => setPrimaryOutputDirectory(e.target.value)} placeholder="dist" disabled={disabled || isWorking || editing} />
            </FormField>
          </div>

          <FormField label="Install commands" hint="one per line, run before the build (optional)">
            <Textarea className="font-mono text-xs" rows={2} value={installCommands} onChange={(e) => setInstallCommands(e.target.value)} placeholder={'npm ci'} disabled={disabled || isWorking || editing} />
          </FormField>

          <FormField label="Run commands" hint="one per line, required">
            <Textarea className="font-mono text-xs" rows={3} value={commands} onChange={(e) => { setCommands(e.target.value); setError(null); }} placeholder={'npm run build'} disabled={disabled || isWorking || editing} />
          </FormField>

          <FormField label="Environment" hint="KEY=VALUE, one per line (optional)">
            <Textarea className="font-mono text-xs" rows={2} value={envText} onChange={(e) => setEnvText(e.target.value)} placeholder={'NODE_ENV=production'} disabled={disabled || isWorking || editing} />
          </FormField>

          {/* Dockerfile — create only (editing it would need a rebuild). */}
          {!editing && (
            <FormField label="Dockerfile" hint="defines the container image the commands run in">
              <Textarea className="font-mono text-xs" rows={8} value={dockerfile} onChange={(e) => { setDockerfile(e.target.value); setError(null); }} disabled={disabled || isWorking} />
            </FormField>
          )}

          {/* Other settings — edit only (the create/build path doesn't accept these). */}
          {editing && (
            <div className="grid grid-cols-2 gap-4">
              <FormField label="Timeout (minutes)" hint="execution contract — not editable">
                <Input type="number" min={0} value={timeout} onChange={(e) => setTimeoutVal(e.target.value)} placeholder="10" disabled />
              </FormField>
              <FormField label="Failure behavior">
                <Select value={failureBehavior} onChange={(e) => setFailureBehavior(e.target.value)} disabled>
                  {FAILURE_BEHAVIORS.map((b) => <option key={b} value={b}>{b}</option>)}
                </Select>
              </FormField>
              <label className="flex items-center gap-2 text-sm text-fg-muted">
                <Checkbox checked={isActive} onChange={(e) => setIsActive(e.target.checked)} disabled={isWorking} /> Active
              </label>
              <label className="flex items-center gap-2 text-sm text-fg-muted">
                <Checkbox checked={isDefault} onChange={(e) => setIsDefault(e.target.checked)} disabled={isWorking} /> Default for its category
              </label>
            </div>
          )}

          <div className="border-t border-default pt-4">
            {/* Build shape + what the build will cost, beside the
                control that spends it. Editing an existing plugin runs no
                build, so the shape only applies to the create path. */}
            {!editing && (
              <>
                <BuildShapeFields
                  tier={creditQuota?.tier}
                  buildClass={buildClass}
                  buildSize={buildSize}
                  onClassChange={setBuildClass}
                  onSizeChange={setBuildSize}
                  disabled={isWorking}
                />
                <BuildCostHint quota={creditQuota} buildSize={buildSize} className="mt-2" />
              </>
            )}
          </div>

          <div className="border-t border-default pt-4 flex items-center justify-between">
            <FormField label="Visibility" hint={visibilityHint(canPublish, 'plugins:publish', true)}>
              <VisibilitySelect value={access} onChange={setAccess} canPublish={canPublish} disabled={isWorking} />
            </FormField>

            {editing ? (
              <Button onClick={handleSave} disabled={disabled || isWorking || !selectedId}>
                {saving ? <><LoadingSpinner size="sm" className="mr-2" />Saving…</> : <><Save className="w-4 h-4 mr-2" />Save changes</>}
              </Button>
            ) : (
              <Button onClick={handleCreate} disabled={disabled || isWorking || buildCreditsBlocked(creditQuota?.summary)}>
                {saving ? <><LoadingSpinner size="sm" className="mr-2" />Queueing build…</> : <><Rocket className="w-4 h-4 mr-2" />Create plugin</>}
              </Button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
