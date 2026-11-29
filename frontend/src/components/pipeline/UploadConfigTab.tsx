import { useEffect, useState, useImperativeHandle, useRef, forwardRef, useId } from 'react';
import { useReportDraftName, type PipelineDraftName } from '@/components/pipeline/DeployWithField';
import { Upload } from 'lucide-react';
import { BuilderProps } from '@/types';
import { ErrorAlert } from '@/components/ui/ErrorAlert';
import { usePipelineIdentity } from '@/hooks/usePipelineIdentity';
import { projectFieldError } from '@/lib/pipeline-naming';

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
}

/** Props for {@link UploadConfigTab}. */
interface UploadConfigTabProps {
  /** Whether the tab inputs should be disabled. */
  disabled?: boolean;
  /** The config's name (project, pipeline name) once it parses with a usable project — what "Deploy with" judges. */
  onDraftChange?: (draft: PipelineDraftName | null) => void;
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
  ({ disabled, onDraftChange }, ref) => {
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

    useImperativeHandle(ref, () => ({
      getProps: async (): Promise<BuilderProps | null> => {
        setPropsError(null);
        // Description/keywords come from the config being read now, not an earlier one.
        descriptionRef.current = '';
        keywordsRef.current = '';
        let propsData: BuilderProps;

        try {
          let raw: Record<string, unknown>;
          if (propsFile) {
            const fileContent = await propsFile.text();
            raw = JSON.parse(fileContent);
          } else if (propsInput.trim()) {
            raw = JSON.parse(propsInput);
          } else {
            setPropsError('Please upload a props file or enter props JSON');
            return null;
          }

          // Support both formats:
          // 1. Full pipeline JSON: { project, props: { synth, ... }, description, keywords }
          // 2. BuilderProps only: { project, synth, ... }
          // (`organization` optional in both: it is the org's pipeline identity.)
          if (raw.props && typeof raw.props === 'object' && !Array.isArray(raw.props)) {
            const inner = raw.props as Record<string, unknown>;
            if (inner.synth && typeof inner.synth === 'object') {
              // Extract description/keywords from the wrapper before unwrapping
              if (typeof raw.description === 'string' && raw.description) {
                descriptionRef.current = raw.description;
              }
              if (Array.isArray(raw.keywords) && raw.keywords.length > 0) {
                keywordsRef.current = raw.keywords.map(String).join(', ');
              }
              raw = inner;
            }
          }

          // Strip wrapper-only fields that may have leaked into the inner shape
          // (or were on a flat BuilderProps payload). The backend rejects
          // unknown fields, so drop them rather than fail validation.
          for (const f of WRAPPER_ONLY_FIELDS) {
            if (f in raw) delete raw[f];
          }

          propsData = raw as unknown as BuilderProps;

          if (!propsData.project || typeof propsData.project !== 'string') {
            setPropsError('Props must include "project" (string)');
            return null;
          }
          const project = propsData.project.trim();
          const projectError = projectFieldError(project, identity);
          if (projectError) {
            setPropsError(projectError);
            return null;
          }
          propsData = { ...propsData, project };
          if (propsData.organization !== undefined) {
            if (typeof propsData.organization !== 'string') {
              setPropsError('"organization" must be a string (or left out: it is set for you)');
              return null;
            }
            if (identity && propsData.organization.trim() !== identity) {
              setPropsError(`"organization" is "${propsData.organization}", but pipelines here are named after "${identity}". Change it or leave it out.`);
              return null;
            }
          }
          if (identity) propsData = { ...propsData, organization: identity };
          if (!propsData.synth || typeof propsData.synth !== 'object') {
            setPropsError('Props must include "synth" object with a "plugin" field');
            return null;
          }

          return propsData;
        } catch {
          setPropsError('Invalid JSON format. Please check your props.');
          return null;
        }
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
