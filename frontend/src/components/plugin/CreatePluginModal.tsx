import { useState, useRef, useEffect, useEffectEvent, useId } from 'react';
import { useMutation } from '@/hooks/useMutation';
import { Upload, CheckCircle } from 'lucide-react';
import { LoadingSpinner } from '@/components/ui/Loading';
import { formatBytes } from '@/lib/format';
import { Modal } from '@/components/ui/Modal';
import { FormField } from '@/components/ui/FormField';
import { VisibilitySelect, visibilityHint } from '@/components/ui/VisibilitySelect';
import { TabBar, type TabBarItem } from '@/components/ui/TabBar';
import { Button } from '@/components/ui/Button';
import { ErrorAlert } from '@/components/ui/ErrorAlert';
import { SuccessAlert } from '@/components/ui/SuccessAlert';
import { FeatureLock } from '@/components/ui/FeatureLock';
import { useFeatureGate } from '@/hooks/useFeatureGate';
import AIPluginBuilderTab from './AIPluginBuilderTab';
import WizardPluginTab from './WizardPluginTab';
import { CatalogDetailsStep } from './CatalogDetailsStep';
import api from '@/lib/api';
import { config } from '@/lib/config';
import { useBuildStatus } from '@/hooks/useBuildStatus';
import { BuildFailureMessage } from './BuildFailureMessage';
import { BuildShapeFields } from './BuildShapeFields';
import { BuildCostHint, buildCreditsBlocked } from '@/components/ui/BuildCostHint';
import { useOwnQuota } from '@/hooks/useOwnQuota';
import type { BuildClass, BuildSize } from '@pipeline-builder/api-core/build-catalog';
import type { PluginCatalogEdits, Visibility } from '@/types';
import { useAutoCloseTimer } from '@/hooks/useAutoCloseTimer';

/** Props for the CreatePluginModal component. */
interface CreatePluginModalProps {
  /** `plugins:publish` — required for the `public` rung of the visibility ladder. */
  canPublish: boolean;
  /** Callback to close the modal. */
  onClose: () => void;
  /** Callback when a plugin is successfully created (upload or AI deploy). */
  onCreated: () => void;
  /** Which tab to open on mount. Defaults to 'ai'. */
  initialTab?: 'upload' | 'ai' | 'wizard';
}

/** Tabbed modal for creating plugins via AI generation, a guided form (wizard), or file upload. */
export default function CreatePluginModal({ canPublish, onClose, onCreated, initialTab = 'ai' }: CreatePluginModalProps) {
  const uid = useId();
  const [activeTab, setActiveTab] = useState<'upload' | 'ai' | 'wizard'>(initialTab);
  // `ai_generation` is a server gate on the plugin generate routes — pre-gate the
  // AI tab so a non-entitled org sees why, not a 403 mid-generation. Treated as
  // entitled until `/config` resolves so an entitled org never flashes the lock.
  const aiGate = useFeatureGate('ai_generation');
  const aiEntitled = aiGate.entitled || !aiGate.isLoaded;

  // Upload tab state
  const [file, setFile] = useState<File | null>(null);
  // Catalog fields the user EDITED in the Catalog details step — only these go
  // up as the `metadata` part; everything else is accepted as detected.
  const [catalogEdits, setCatalogEdits] = useState<PluginCatalogEdits>({});
  // `org` is the backend's create default for plugins; `private` is opt-in.
  const [access, setAccess] = useState<Visibility>('org');
  // Build shape. Both default to what every tier has, so an org that
  // never touches these fields submits exactly what it submitted before.
  const [buildClass, setBuildClass] = useState<BuildClass>('standard');
  const [buildSize, setBuildSize] = useState<BuildSize>('1x');
  const [validationError, setValidationError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [requestId, setRequestId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const autoClose = useAutoCloseTimer();
  const fileInputId = useId();

  // SSE build progress — driven by the requestId returned from the 202
  // upload response. Stays idle when requestId is null.
  // The org's CPU-credit budget, for the pre-submit cost line and the size
  // gate. Re-read when a build settles (`isBuilding` falling), so the number
  // reflects the build that just ran. Fails open to null — a quota read that
  // fails must not lock an upload the server would have accepted.
  const { quota: creditQuota } = useOwnQuota('cpuCredits', requestId !== null);

  const { status: buildStatus, events, lastEvent } = useBuildStatus(requestId);
  const isBuilding = requestId !== null && buildStatus === 'building';
  const isComplete = buildStatus === 'completed';
  const isFailed = buildStatus === 'failed';

  // Close modal shortly after a successful build so the user sees the
  // completion state before it disappears. An Effect Event, so the timer
  // calls the parent's CURRENT callbacks, and a re-rendered parent passing new
  // ones neither restarts nor re-fires it (only `buildStatus` does).
  const finishBuild = useEffectEvent(() => {
    onCreated();
    onClose();
  });
  useEffect(() => {
    if (buildStatus === 'completed') {
      const timer = setTimeout(() => finishBuild(), 2000);
      return () => clearTimeout(timer);
    }
  }, [buildStatus]);

  const upload = useMutation({
    fn: async (f: File, a: Visibility, edits: PluginCatalogEdits, cls: BuildClass, size: BuildSize) => {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), config.pluginBuildTimeoutMs);
      try {
        return await api.uploadPlugin(f, a, { signal: controller.signal, catalogEdits: edits, buildClass: cls, buildSize: size });
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          throw new Error('Upload timed out. Please try again with a smaller file or check your connection.');
        }
        throw err;
      } finally {
        clearTimeout(timeoutId);
      }
    },
  });
  const loading = upload.pending;
  const error = validationError || upload.error;

  const acceptFile = (selected: File | undefined) => {
    if (selected) {
      const validTypes = ['application/zip', 'application/x-zip-compressed', 'application/gzip', 'application/x-gzip'];
      const validExtensions = ['.zip', '.tar.gz', '.tgz'];
      const hasValidExtension = validExtensions.some(ext => selected.name.toLowerCase().endsWith(ext));

      if (!validTypes.includes(selected.type) && !hasValidExtension) {
        setValidationError('Please select a .zip or .tar.gz file');
        return;
      }

      setFile(selected);
      setCatalogEdits({});
      setValidationError(null);
    }
  };
  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => acceptFile(e.target.files?.[0]);
  // The drop zone says "or drag and drop", so a dropped archive is taken like a picked one.
  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (uploadDisabled) return;
    acceptFile(e.dataTransfer.files?.[0]);
  };

  const handleUpload = async () => {
    if (!file) {
      setValidationError('Please select a file to upload');
      return;
    }

    setValidationError(null);
    setSuccess(null);
    setRequestId(null);

    const response = await upload.run(file, access, catalogEdits, buildClass, buildSize);

    if (response) {
      if (response.statusCode === 202 && response.data?.requestId) {
        // Build queued — start listening for SSE events. Clear the
        // file input so the user can't double-submit while building.
        setRequestId(response.data.requestId);
        setFile(null);
        setCatalogEdits({});
        if (fileInputRef.current) fileInputRef.current.value = '';
      } else if (response.success) {
        // Synchronous 201: a metadata-only plugin (no image to build) is
        // registered without going through the build queue.
        setSuccess('Plugin uploaded successfully!');
        setFile(null);
        setCatalogEdits({});
        if (fileInputRef.current) fileInputRef.current.value = '';
        onCreated();
        autoClose.schedule(onClose, 2000);
      }
    }
  };

  const handleRetry = () => {
    setRequestId(null);
    setFile(null);
    setCatalogEdits({});
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  /** Shared reset run when switching tabs — keeps the inactive tab clean. */
  const resetUploadState = () => {
    setValidationError(null);
    upload.reset();
    setSuccess(null);
    setFile(null);
    setCatalogEdits({});
    setRequestId(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  // A Wizard / AI tab queueing or running a build (it owns that build's SSE
  // subscription, so unmounting it would lose the build's completion).
  const [tabBuilding, setTabBuilding] = useState(false);

  // Disable tab-switching mid-build so the user can't tear down the SSE
  // subscription while events are still streaming in — on whichever tab.
  const tabDisabled = isBuilding || tabBuilding;

  const tabItems: TabBarItem[] = [
    { id: 'ai', label: 'AI Builder' },
    { id: 'wizard', label: 'Wizard' },
    { id: 'upload', label: 'Upload' },
  ];

  const tabs = (
    <div className="px-6">
      <TabBar
        items={tabItems}
        activeId={activeTab}
        // Lock tab-switching mid-build so the SSE subscription isn't torn down.
        disabledIds={tabDisabled ? ['ai', 'wizard', 'upload'] : undefined}
        onSelect={(id) => { setActiveTab(id as 'upload' | 'ai' | 'wizard'); resetUploadState(); }}
        className="!mb-0"
      />
    </div>
  );

  const uploadDisabled = loading || isBuilding;
  const uploadFooter = (
    <div className="flex justify-end space-x-3">
      <Button variant="secondary" onClick={onClose} disabled={isBuilding}>
        {isComplete ? 'Close' : 'Cancel'}
      </Button>
      {isFailed && (
        <Button onClick={handleRetry}>
          <Upload className="w-4 h-4 mr-2" />Retry
        </Button>
      )}
      {/* Disabled on the SAME predicate the hint renders its refusal from, so
          the control and the explanation can never disagree. */}
      {!requestId && (
        <Button onClick={handleUpload} disabled={uploadDisabled || !file || buildCreditsBlocked(creditQuota?.summary)}>
          {loading ? (
            <><LoadingSpinner size="sm" className="mr-2" />Uploading...</>
          ) : (
            <><Upload className="w-4 h-4 mr-2" />Upload</>
          )}
        </Button>
      )}
    </div>
  );

  const aiFooter = (
    <div className="flex justify-end">
      <Button variant="secondary" onClick={onClose} disabled={tabBuilding}>
        Cancel
      </Button>
    </div>
  );

  return (
    <Modal
      title="Create plugin"
      onClose={onClose}
      maxWidth="max-w-2xl"
      tall
      subHeader={tabs}
      footer={activeTab === 'upload' ? uploadFooter : aiFooter}
    >
      {activeTab === 'upload' ? (
        <>
          <ErrorAlert message={error} className="mb-4" />
          <SuccessAlert message={success} className="mb-4" />
          {isComplete && (
            <div className="alert-success mb-4">
              <p className="flex items-center gap-2">
                <CheckCircle className="w-4 h-4" />
                Plugin deployed successfully!
              </p>
            </div>
          )}
          {isFailed && lastEvent && <BuildFailureMessage event={lastEvent} className="mb-4" />}

          {/* Build progress log — shown once the upload has been queued
              (requestId set) and SSE events start arriving. */}
          {requestId && events.length > 0 && (
            <div className="mb-4 rounded-lg border border-default bg-canvas p-3 max-h-48 overflow-y-auto">
              <p className="text-xs font-medium text-fg-muted mb-2">Build log</p>
              {events.map((event, i) => (
                <div key={i} className={`text-xs font-mono py-0.5 ${
                  event.type === 'ERROR' ? 'text-danger' :
                  event.type === 'COMPLETED' ? 'text-success' :
                  'text-fg-muted'
                }`}>
                  {event.message}
                </div>
              ))}
              {isBuilding && (
                <div className="flex items-center gap-2 mt-1 text-xs text-brand">
                  <LoadingSpinner size="sm" /> Building...
                </div>
              )}
            </div>
          )}

          {/* Upload form (hidden once a build is in flight — the progress
              log above is the active surface in that state). */}
          {!requestId && (
            <div className="space-y-4">
              <div>
                <span className="label" id={`${uid}-plugin-file`}>Plugin file (.zip or .tar.gz)</span>
                <div role="group" aria-labelledby={`${uid}-plugin-file`} onDragOver={(e) => e.preventDefault()} onDrop={handleDrop} className="mt-1 flex justify-center px-6 pt-5 pb-6 border-2 border-default border-dashed rounded-xl hover:border-gray-400 dark:hover:border-gray-500 transition-colors bg-gray-50/50 dark:bg-gray-800/50">
                  <div className="space-y-1 text-center">
                    <Upload className="mx-auto h-12 w-12 text-fg-subtle" />
                    <div className="flex text-sm text-fg-muted">
                      <label htmlFor={fileInputId} className="relative cursor-pointer rounded-md font-medium text-brand hover:text-info focus-within:outline-none focus-within:ring-2 focus-within:ring-offset-2 focus-within:ring-blue-500">
                        <span>Select a file</span>
                        <input id={fileInputId} name="file-upload" type="file" className="sr-only" ref={fileInputRef} accept=".zip,.tar.gz,.tgz" onChange={handleFileSelect} disabled={uploadDisabled} />
                      </label>
                      <p className="pl-1">or drag and drop</p>
                    </div>
                    <p className="text-xs text-fg-muted">ZIP or TAR.GZ up to 100MB</p>
                  </div>
                </div>
                {file && (
                  <p className="mt-2 text-sm text-fg-muted">
                    Selected: <span className="font-medium text-fg">{file.name}</span>
                    <span className="text-fg-subtle ml-2">({formatBytes(file.size)})</span>
                  </p>
                )}
              </div>

              <FormField label="Visibility" hint={visibilityHint(canPublish, 'plugins:publish', true)}>
                <VisibilitySelect value={access} onChange={setAccess} canPublish={canPublish} disabled={uploadDisabled} />
              </FormField>

              <BuildShapeFields
                tier={creditQuota?.tier}
                buildClass={buildClass}
                buildSize={buildSize}
                onClassChange={setBuildClass}
                onSizeChange={setBuildSize}
                disabled={uploadDisabled}
              />
              {/* What this build will cost, said before it is submitted rather
                  than discovered as a 429 after the ZIP has already uploaded. */}
              <BuildCostHint quota={creditQuota} buildSize={buildSize} />

              {/* Catalog details: detected from the package, accepted or
                  edited. Re-keyed per file so a new pick re-inspects cleanly. */}
              {file && (
                <CatalogDetailsStep
                  key={`${file.name}:${file.size}:${file.lastModified}`}
                  file={file}
                  edits={catalogEdits}
                  onEditsChange={setCatalogEdits}
                  disabled={uploadDisabled}
                />
              )}
            </div>
          )}
        </>
      ) : activeTab === 'wizard' ? (
        <WizardPluginTab
          canPublish={canPublish}
          disabled={false}
          onCreated={onCreated}
          onClose={onClose}
          onBuildingChange={setTabBuilding}
        />
      ) : !aiEntitled ? (
        // The plugin service puts `requireFeature('ai_generation')` on
        // /plugins/generate[/stream] and /plugins/providers, so without the
        // entitlement this tab could only ever 403 on Generate. Say so up front
        // (matching CreatePipelineModal) and point at the two tabs that don't
        // need AI, instead of rendering a builder that dead-ends.
        <div className="space-y-3">
          <FeatureLock flag="ai_generation" />
          <p className="text-sm text-fg-muted">
            The <span className="font-medium">Wizard</span> and <span className="font-medium">Upload</span> tabs build a
            plugin without AI.
          </p>
        </div>
      ) : (
        <AIPluginBuilderTab
          canPublish={canPublish}
          disabled={false}
          onCreated={onCreated}
          onClose={onClose}
          onBuildingChange={setTabBuilding}
        />
      )}
    </Modal>
  );
}
