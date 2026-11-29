import { ReactNode } from 'react';
import { FormField } from '@/components/ui/FormField';
import { Input } from '@/components/ui/Input';
import { Textarea } from '@/components/ui/Textarea';
import { derivedPipelineNamePreview } from '@/lib/pipeline-naming';

/** Props for {@link PipelineConfigSection}. */
interface PipelineConfigSectionProps {
  /** Project identifier value. */
  project: string;
  /** The org's pipeline identity, shown read-only ('' while it loads). */
  organization: string;
  /** Pipeline name value (auto-generated or manually overridden). */
  pipelineName: string;
  /** Optional description text (only shown when onDescriptionChange is provided). */
  description?: string;
  /** Optional comma-separated keywords (only shown when onKeywordsChange is provided). */
  keywords?: string;
  /** Callback when the project field changes. */
  onProjectChange: (val: string) => void;
  /** Callback when the pipeline name field changes. */
  onPipelineNameChange: (val: string) => void;
  /** Callback when the description field changes (presence also controls field visibility). */
  onDescriptionChange?: (val: string) => void;
  /** Callback when the keywords field changes (presence also controls field visibility). */
  onKeywordsChange?: (val: string) => void;
  /** Whether all inputs should be disabled. */
  disabled?: boolean;
  /**
   * Editing an existing pipeline: the project and organization were fixed at
   * create (the server refuses a change), so both show read-only.
   */
  identityFixed?: boolean;
  /**
   * The pipeline is registered as deployed under its name, so the name shows
   * read-only (a rename would deploy a second stack and orphan the first).
   */
  pipelineNameLocked?: boolean;
  /** Validation errors keyed by field name (e.g. 'project', 'pipelineName'). */
  errors?: Record<string, string>;
  /** Additional content rendered below the core fields (e.g. global metadata, defaults, role). */
  children?: ReactNode;
}

/**
 * Section for the core pipeline identity fields: project, organization,
 * pipeline name, and optionally description and keywords.
 *
 * The organization is the org's pipeline identity (read-only: the server sets
 * it). The pipeline name is optional — empty, the server derives it, and the
 * placeholder previews `<organization>-<project>-pipeline`.
 * Accepts children for rendering additional sub-sections within this configuration block.
 */
export default function PipelineConfigSection({
  project, organization, pipelineName, description, keywords,
  onProjectChange, onPipelineNameChange, onDescriptionChange, onKeywordsChange,
  disabled, identityFixed = false, pipelineNameLocked = false, errors = {}, children,
}: PipelineConfigSectionProps) {
  return (
    <div className="space-y-4">
      <h3 className="text-sm font-semibold text-fg uppercase tracking-wide">
        Pipeline Configuration
      </h3>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <FormField
          label="Project *"
          error={errors.project}
          hint={identityFixed ? 'Set when the pipeline is created: it is the pipeline\'s slot and names its stack.' : undefined}
        >
          <Input
            type="text"
            value={project}
            onChange={(e) => onProjectChange(e.target.value)}
            placeholder="my-project"
            readOnly={identityFixed}
            disabled={disabled}
          />
        </FormField>
        <FormField
          label="Organization"
          hint={identityFixed
            ? 'Set when the pipeline is created, like the project.'
            : 'Your organization\'s pipeline name. Every pipeline it creates is named after it; it can\'t be changed.'}
        >
          <Input
            type="text"
            value={organization}
            readOnly
            placeholder="Loading…"
          />
        </FormField>
      </div>

      {onDescriptionChange && (
        <FormField label="Description">
          <Textarea
            value={description ?? ''}
            onChange={(e) => onDescriptionChange(e.target.value)}
            rows={2}
            placeholder="Brief description of this pipeline"
            disabled={disabled}
          />
        </FormField>
      )}

      {onKeywordsChange && (
        <FormField label="Keywords (comma-separated)">
          <Input
            type="text"
            value={keywords ?? ''}
            onChange={(e) => onKeywordsChange(e.target.value)}
            placeholder="keyword1, keyword2, keyword3"
            disabled={disabled}
          />
        </FormField>
      )}

      <FormField
        label="Pipeline name"
        error={errors.pipelineName}
        hint={pipelineNameLocked
          ? 'This pipeline is deployed under this name: renaming it would deploy a new stack and orphan the old one, so it can\'t be changed.'
          : 'Optional. Left empty, it is derived from the organization and project.'}
      >
        <Input
          type="text"
          value={pipelineName}
          onChange={(e) => onPipelineNameChange(e.target.value)}
          placeholder={derivedPipelineNamePreview(organization, project)}
          readOnly={pipelineNameLocked}
          disabled={disabled}
        />
      </FormField>

      {children && (
        <div className="space-y-3">
          {children}
        </div>
      )}
    </div>
  );
}
