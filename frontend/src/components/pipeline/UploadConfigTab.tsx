import { useEffect, useState, useImperativeHandle, useRef, forwardRef, useId } from 'react';
import { useReportDraftName, type PipelineDraftName } from '@/components/pipeline/DeployWithField';
import { Upload } from 'lucide-react';
import { BuilderProps } from '@/types';
import { ErrorAlert } from '@/components/ui/ErrorAlert';
import { usePipelineIdentity } from '@/hooks/usePipelineIdentity';
import { projectFieldError } from '@/lib/pipeline-naming';
import { useReportCheckDraft, type CheckDraft } from '@/hooks/usePipelineCheck';

/**
 * Wrapper-only fields on the pipeline upload JSON that must be stripped
 * before passing the inner shape to the backend as `BuilderProps`. Anything
 * here that lands inside `props` would otherwise leak through.
 */
const WRAPPER_ONLY_FIELDS = ['version', 'tags', 'description', 'keywords', 'props'] as const;

/** Methods exposed to the parent modal via ref. */
export interface UploadConfigTabRef {
  /** Parses the uploaded/pasted JSON and returns BuilderProps, or null on validation failure. */
  getProps: () => Promise<BuilderProps | null>;
  /** Returns the description extracted from the uploaded JSON wrapper, if present. */
  getDescription: () => string;
  /** Returns keywords extracted from the uploaded JSON wrapper as a comma-separated string. */
  getKeywords: () => string;
  /** Put `json` in the editor (Edit JSON from a generated draft), replacing a chosen file. */
  loadJson: (json: string) => void;
}

/** Props for {@link UploadConfigTab}. */
interface UploadConfigTabProps {
  /** Whether the tab inputs should be disabled. */
  disabled?: boolean;
  /** The config's name (project, pipeline name) once it parses with a usable project — what "Deploy with" judges. */
  onDraftChange?: (draft: PipelineDraftName | null) => void;
  /** The config the modal's Check validates, once it parses (null otherwise). */
  onCheckDraft?: (draft: CheckDraft | null) => void;
  /** Whether the editor holds a config the discard prompt must protect. */
  onDirtyChange?: (dirty: boolean) => void;
}

/** The project and pipeline name of an uploaded / pasted config (either format), or null when it does not parse or has none. */
function draftNameOfJson(text: string, identity: string | null): PipelineDraftName | null {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return null; }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  let r = raw as Record<string, unknown>;
  if (r.props && typeof r.props === 'object' && !Array.isArray(r.props)) {
    const inner = r.props as Record<string, unknown>;
    if (inner.synth && typeof inner.synth === 'object') r = inner;
  }
  const project = typeof r.project === 'string' ? r.project.trim() : '';
  if (!project || projectFieldError(project, identity)) return null;
  const pipelineName = typeof r.pipelineName === 'string' ? r.pipelineName.trim() : '';
  return { project, ...(pipelineName ? { pipelineName } : {}) };
}

/** A config read from JSON: the props to submit and the wrapper's description / keywords — or why it cannot be used. */
type ParsedUpload = { props: BuilderProps; description?: string; keywords?: string } | { error: string };

/**
 * Read an uploaded / pasted config. Supports both formats:
 *  1. Full pipeline JSON: { project, props: { synth, ... }, description, keywords }
 *  2. BuilderProps only: { project, synth, ... }
 * (`organization` optional in both: it is the org's pipeline identity; a
 * different one is refused, as the server would.)
 */
function parseUploadedConfig(text: string, identity: string | null): ParsedUpload {
  let raw: Record<string, unknown>;
  try {
    const value: unknown = JSON.parse(text);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return { error: 'Invalid JSON format. Please check your props.' };
    raw = { ...(value as Record<string, unknown>) };
  } catch {
    return { error: 'Invalid JSON format. Please check your props.' };
  }
  let description: string | undefined;
  let keywords: string | undefined;
  if (raw.props && typeof raw.props === 'object' && !Array.isArray(raw.props)) {
    const inner = raw.props as Record<string, unknown>;
    if (inner.synth && typeof inner.synth === 'object') {
      // Extract description/keywords from the wrapper before unwrapping
      if (typeof raw.description === 'string' && raw.description) description = raw.description;
      if (Array.isArray(raw.keywords) && raw.keywords.length > 0) keywords = raw.keywords.map(String).join(', ');
      raw = { ...inner };
    }
  }
  // Strip wrapper-only fields that may have leaked into the inner shape (or
  // were on a flat BuilderProps payload). The backend rejects unknown fields.
  for (const f of WRAPPER_ONLY_FIELDS) {
    if (f in raw) delete raw[f];
  }
  let props = raw as unknown as BuilderProps;
  if (!props.project || typeof props.project !== 'string') return { error: 'Props must include "project" (string)' };
  const project = props.project.trim();
  const projectError = projectFieldError(project, identity);
  if (projectError) return { error: projectError };
  props = { ...props, project };
  if (props.organization !== undefined) {
    if (typeof props.organization !== 'string') return { error: '"organization" must be a string (or left out: it is set for you)' };
    if (identity && props.organization.trim() !== identity) {
      return { error: `"organization" is "${props.organization}", but pipelines here are named after "${identity}". Change it or leave it out.` };
    }
  }
  if (identity) props = { ...props, organization: identity };
  if (!props.synth || typeof props.synth !== 'object') return { error: 'Props must include "synth" object with a "plugin" field' };
  return { props, ...(description ? { description } : {}), ...(keywords ? { keywords } : {}) };
}

/**
 * Tab for uploading or pasting a pipeline configuration as JSON.
 *
 * Accepts either a JSON file upload or raw JSON pasted into a textarea.
 * Supports both the full pipeline wrapper format (with props/description/keywords)
 * and standalone BuilderProps format. The organization is the org's pipeline
 * identity: filled in when the JSON has none, and a different one is refused
 * here (the server would refuse it too); the project is checked against the
 * shared naming limits.
 */
const UploadConfigTab = forwardRef<UploadConfigTabRef, UploadConfigTabProps>(
  ({ disabled, onDraftChange, onCheckDraft, onDirtyChange }, ref) => {
    const uid = useId();
    const [propsInput, setPropsInput] = useState('');
    const [propsFile, setPropsFile] = useState<File | null>(null);
    const [propsError, setPropsError] = useState<string | null>(null);
    const descriptionRef = useRef('');
    const keywordsRef = useRef('');
    const { organization: identity } = usePipelineIdentity();
    // What "Deploy with" judges: the config's name, re-read as it is pasted or uploaded.
    const [draftText, setDraftText] = useState('');
    useEffect(() => {
      if (!propsFile) { setDraftText(propsInput); return undefined; }
      let live = true;
      void Promise.resolve().then(() => propsFile.text()).then((t) => { if (live) setDraftText(t); }, () => { if (live) setDraftText(''); });
      return () => { live = false; };
    }, [propsFile, propsInput]);
    useReportDraftName(onDraftChange, draftNameOfJson(draftText, identity));

    const parsed = draftText.trim() ? parseUploadedConfig(draftText, identity) : null;
    useReportCheckDraft(onCheckDraft, parsed && 'props' in parsed
      ? { props: parsed.props, ...(parsed.description ? { description: parsed.description } : {}), ...(parsed.keywords ? { keywords: parsed.keywords.split(',').map((k) => k.trim()) } : {}) }
      : null);
    useEffect(() => { onDirtyChange?.(!!propsInput.trim() || !!propsFile); }, [propsInput, propsFile, onDirtyChange]);

    useImperativeHandle(ref, () => ({
      getProps: async (): Promise<BuilderProps | null> => {
        setPropsError(null);
        // Description/keywords come from the config being read now, not an earlier one.
        descriptionRef.current = '';
        keywordsRef.current = '';
        let text: string;
        if (propsFile) {
          try {
            text = await propsFile.text();
          } catch {
            setPropsError('Could not read the file.');
            return null;
          }
        } else if (propsInput.trim()) {
          text = propsInput;
        } else {
          setPropsError('Please upload a props file or enter props JSON');
          return null;
        }
        const result = parseUploadedConfig(text, identity);
        if ('error' in result) {
          setPropsError(result.error);
          return null;
        }
        descriptionRef.current = result.description ?? '';
        keywordsRef.current = result.keywords ?? '';
        return result.props;
      },
      loadJson: (json: string) => {
        setPropsFile(null);
        setPropsInput(json);
        setPropsError(null);
      },
      getDescription: () => descriptionRef.current,
      getKeywords: () => keywordsRef.current,
    }));

    const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (file) {
        if (!file.name.endsWith('.json')) {
          setPropsError('Please upload a JSON file');
          return;
        }
        setPropsFile(file);
        setPropsInput('');
        setPropsError(null);
      }
      // Clear the input so choosing the same file again (after pasting) still fires onChange.
      e.target.value = '';
    };

    return (
      <div>
        <label className="label" htmlFor={`${uid}-props-json`}>
          Pipeline Props (JSON)
        </label>

        {/* File Upload */}
        <div className="mb-3">
          <label
            htmlFor={`${uid}-props-file`}
            className="flex items-center justify-center w-full px-4 py-3 border-2 border-dashed border-default rounded-xl cursor-pointer hover:border-brand focus-within:border-brand focus-within:ring-2 focus-within:ring-brand transition-colors bg-gray-50/50 dark:bg-gray-800/50"
          >
            <div className="text-center">
              <Upload className="mx-auto h-8 w-8 text-fg-subtle" />
              <p className="mt-1 text-sm text-fg-muted">
                {propsFile ? propsFile.name : 'Click to upload props.json'}
              </p>
            </div>
            <input
              id={`${uid}-props-file`}
              type="file"
              accept=".json"
              onChange={handleFileUpload}
              className="sr-only"
              disabled={disabled}
            />
          </label>
        </div>

        <div className="relative">
          <div className="absolute inset-0 flex items-center">
            <div className="w-full border-t border-default" />
          </div>
          <div className="relative flex justify-center text-sm">
            <span className="px-2 bg-surface text-fg-muted">or paste JSON</span>
          </div>
        </div>

        <textarea
          id={`${uid}-props-json`}
          value={propsInput}
          onChange={(e) => {
            setPropsInput(e.target.value);
            setPropsFile(null);
            setPropsError(null);
          }}
          placeholder={`{
  "project": "my-project",
  "synth": {
    "source": { "type": "github", "options": { "repo": "owner/repo" } },
    "plugin": { "name": "my-plugin" }
  }
}`}
          rows={10}
          className="input mt-3 font-mono text-xs"
          disabled={disabled}
        />

        <ErrorAlert message={propsError} className="mt-2" />

        <p className="mt-2 text-xs text-fg-muted">
          Required: project. The organization is set for you{identity ? <> — pipelines here are named after &quot;{identity}&quot;</> : null}. Full BuilderProps schema supported.
        </p>
      </div>
    );
  }
);

UploadConfigTab.displayName = 'UploadConfigTab';
export default UploadConfigTab;
