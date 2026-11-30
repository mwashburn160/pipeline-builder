import { FormBuilderState } from '@/types/form-types';
import { FormField } from '@/components/ui/FormField';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { Checkbox } from '@/components/ui/Checkbox';
import { ConnectionArnField } from './ConnectionArnField';
import { SourceConnectionPicker } from '../SourceConnectionPicker';
import type { SourcePick } from '@/lib/pipeline-source-draft';

/** Props for {@link SourceTypeEditor}. */
interface SourceTypeEditorProps {
  /** Currently selected source type (github, s3, codestar, or codecommit). */
  sourceType: FormBuilderState['synth']['sourceType'];
  /** S3 source configuration values. */
  s3: FormBuilderState['synth']['s3'];
  /** GitHub source configuration values. */
  github: FormBuilderState['synth']['github'];
  /** CodeStar source configuration values. */
  codestar: FormBuilderState['synth']['codestar'];
  /** CodeCommit source configuration values. */
  codecommit: FormBuilderState['synth']['codecommit'];
  /** Callback when the source type selector changes. */
  onSourceTypeChange: (type: FormBuilderState['synth']['sourceType']) => void;
  /** Callback when an S3 source field changes. */
  onS3Change: (field: string, value: string) => void;
  /** Callback when a GitHub source field changes. */
  onGithubChange: (field: string, value: string) => void;
  /** Callback when a CodeStar source field changes. */
  onCodestarChange: (field: string, value: string | boolean) => void;
  /** Callback when a CodeCommit source field changes. */
  onCodecommitChange: (field: string, value: string) => void;
  /** Whether all inputs should be disabled. */
  disabled?: boolean;
  /** Validation errors keyed by field path (e.g. 'synth.github.repo'). */
  errors?: Record<string, string>;
  /**
   * A stored pipeline (the edit page): the CodeStar connection is picked from the
   * deploy account's connections (or the stored GitHub token, which switches the
   * source to GitHub). Absent — the Wizard, a template — it is the ARN field.
   */
  connectionPicker?: { pipelineId: string };
}

/**
 * The repository URL the picker matches connections against. A codestar `repo`
 * is `owner/repo` with no host, so it is read as github.com — the provider most
 * connections serve; a GitLab / Bitbucket pipeline's stored ARN then shows in the
 * picker's paste field (it is not among the GitHub connections). A templated or
 * malformed repo gives '' (the plain ARN field).
 */
function pickerGitUrl(repo: string): string {
  const value = repo.trim();
  return /^[^/\s{}]+\/[^\s{}]+$/.test(value) ? `https://github.com/${value}` : '';
}

/**
 * Editor for configuring the pipeline source type and its provider-specific options.
 *
 * Renders a source type selector (GitHub, S3, CodeStar) and conditionally displays
 * the relevant fields for the selected provider (repo, branch, bucket, connection ARN, etc.).
 */
export default function SourceTypeEditor({
  sourceType, s3, github, codestar, codecommit,
  onSourceTypeChange, onS3Change, onGithubChange, onCodestarChange, onCodecommitChange,
  disabled, errors = {}, connectionPicker,
}: SourceTypeEditorProps) {
  // The stored GitHub token: the same repository read by a token-less GitHub source.
  const switchToGitHubToken = () => {
    onGithubChange('repo', codestar.repo);
    onGithubChange('branch', codestar.branch);
    onGithubChange('trigger', codestar.trigger);
    onGithubChange('schedule', codestar.schedule);
    onGithubChange('token', '');
    onSourceTypeChange('github');
  };
  const pickSource = (pick: SourcePick) => {
    if (pick.type === 'github') switchToGitHubToken();
    else onCodestarChange('connectionArn', pick.connectionArn);
  };
  const gitUrl = connectionPicker ? pickerGitUrl(codestar.repo) : '';
  return (
    <div className="space-y-3">
      <FormField label="Source type">
        <Select
          value={sourceType}
          onChange={(e) => onSourceTypeChange(e.target.value as FormBuilderState['synth']['sourceType'])}
          disabled={disabled}
        >
          <option value="github">GitHub</option>
          <option value="s3">S3</option>
          <option value="codestar">CodeStar</option>
          <option value="codecommit">CodeCommit</option>
        </Select>
      </FormField>

      {sourceType === 's3' && (
        <div className="space-y-3 pl-4 border-l-2 border-default">
          <FormField label="Bucket name *" error={errors['synth.s3.bucketName']}>
            <Input
              type="text"
              value={s3.bucketName}
              onChange={(e) => onS3Change('bucketName', e.target.value)}
              placeholder="my-source-bucket"
              disabled={disabled}
            />
          </FormField>
          <FormField label="Object key">
            <Input
              type="text"
              value={s3.objectKey}
              onChange={(e) => onS3Change('objectKey', e.target.value)}
              placeholder="source.zip"
              disabled={disabled}
            />
          </FormField>
          <FormField label="Trigger">
            <Select
              value={s3.trigger}
              onChange={(e) => onS3Change('trigger', e.target.value)}
              disabled={disabled}
            >
              <option value="NONE">None (Manual)</option>
              <option value="AUTO">Auto</option>
              <option value="SCHEDULE">On schedule</option>
            </Select>
          </FormField>
          {s3.trigger === 'SCHEDULE' && (
            <FormField label="Schedule expression" hint="Use rate() or cron() syntax. Example: rate(1 day), cron(0 8 * * ? *)">
              <Input
                type="text"
                placeholder="rate(1 day) or cron(0 0 * * ? *)"
                value={s3.schedule || ''}
                onChange={(e) => onS3Change('schedule', e.target.value)}
                disabled={disabled}
              />
            </FormField>
          )}
        </div>
      )}

      {sourceType === 'github' && (
        <div className="space-y-3 pl-4 border-l-2 border-default">
          <FormField label="Repository *" error={errors['synth.github.repo']}>
            <Input
              type="text"
              value={github.repo}
              onChange={(e) => onGithubChange('repo', e.target.value)}
              placeholder="owner/repo"
              disabled={disabled}
            />
          </FormField>
          <FormField label="Branch">
            <Input
              type="text"
              value={github.branch}
              onChange={(e) => onGithubChange('branch', e.target.value)}
              placeholder="main"
              disabled={disabled}
            />
          </FormField>
          <FormField label="Token (PAT)">
            <Input
              type="text"
              autoComplete="off"
              value={github.token}
              onChange={(e) => onGithubChange('token', e.target.value)}
              placeholder="ghp_..."
              disabled={disabled}
              style={{ WebkitTextSecurity: 'disc' } as React.CSSProperties}
            />
          </FormField>
          <FormField label="Trigger">
            <Select
              value={github.trigger}
              onChange={(e) => onGithubChange('trigger', e.target.value)}
              disabled={disabled}
            >
              <option value="NONE">None (Manual)</option>
              <option value="AUTO">Auto</option>
              <option value="SCHEDULE">On schedule</option>
            </Select>
          </FormField>
          {github.trigger === 'SCHEDULE' && (
            <FormField label="Schedule expression" hint="Use rate() or cron() syntax. Example: rate(1 day), cron(0 8 * * ? *)">
              <Input
                type="text"
                placeholder="rate(1 day) or cron(0 0 * * ? *)"
                value={github.schedule || ''}
                onChange={(e) => onGithubChange('schedule', e.target.value)}
                disabled={disabled}
              />
            </FormField>
          )}
        </div>
      )}

      {sourceType === 'codestar' && (
        <div className="space-y-3 pl-4 border-l-2 border-default">
          <FormField label="Repository *" error={errors['synth.codestar.repo']}>
            <Input
              type="text"
              value={codestar.repo}
              onChange={(e) => onCodestarChange('repo', e.target.value)}
              placeholder="owner/repo"
              disabled={disabled}
            />
          </FormField>
          <FormField label="Branch">
            <Input
              type="text"
              value={codestar.branch}
              onChange={(e) => onCodestarChange('branch', e.target.value)}
              placeholder="main"
              disabled={disabled}
            />
          </FormField>
          {connectionPicker && gitUrl ? (
            <SourceConnectionPicker
              gitUrl={gitUrl}
              pipelineId={connectionPicker.pipelineId}
              value={{ type: 'codestar', connectionArn: codestar.connectionArn }}
              onChange={pickSource}
              error={errors['synth.codestar.connectionArn']}
              disabled={disabled}
            />
          ) : (
            <ConnectionArnField
              value={codestar.connectionArn}
              onChange={(v) => onCodestarChange('connectionArn', v)}
              error={errors['synth.codestar.connectionArn']}
              showError={false}
              disabled={disabled}
            />
          )}
          <FormField label="Trigger">
            <Select
              value={codestar.trigger}
              onChange={(e) => onCodestarChange('trigger', e.target.value)}
              disabled={disabled}
            >
              <option value="NONE">None (Manual)</option>
              <option value="AUTO">Auto</option>
              <option value="SCHEDULE">On schedule</option>
            </Select>
          </FormField>
          {codestar.trigger === 'SCHEDULE' && (
            <FormField label="Schedule expression" hint="Use rate() or cron() syntax. Example: rate(1 day), cron(0 8 * * ? *)">
              <Input
                type="text"
                placeholder="rate(1 day) or cron(0 0 * * ? *)"
                value={codestar.schedule || ''}
                onChange={(e) => onCodestarChange('schedule', e.target.value)}
                disabled={disabled}
              />
            </FormField>
          )}
          <div className="flex items-center">
            <Checkbox
              id="codeBuildCloneOutput"
              checked={codestar.codeBuildCloneOutput}
              onChange={(e) => onCodestarChange('codeBuildCloneOutput', e.target.checked)}
              disabled={disabled}
              className="h-4 w-4 text-brand focus:ring-[color:var(--pb-ring)]"
            />
            <label htmlFor="codeBuildCloneOutput" className="ml-2 text-sm text-fg-muted">
              CodeBuild Clone Output
            </label>
          </div>
        </div>
      )}

      {sourceType === 'codecommit' && (
        <div className="space-y-3 pl-4 border-l-2 border-default">
          <FormField label="Repository name *" error={errors['synth.codecommit.repositoryName']}>
            <Input
              type="text"
              value={codecommit.repositoryName}
              onChange={(e) => onCodecommitChange('repositoryName', e.target.value)}
              placeholder="my-repo"
              disabled={disabled}
            />
          </FormField>
          <FormField label="Branch">
            <Input
              type="text"
              value={codecommit.branch}
              onChange={(e) => onCodecommitChange('branch', e.target.value)}
              placeholder="main"
              disabled={disabled}
            />
          </FormField>
          <FormField label="Trigger">
            <Select
              value={codecommit.trigger}
              onChange={(e) => onCodecommitChange('trigger', e.target.value)}
              disabled={disabled}
            >
              <option value="NONE">None (Manual)</option>
              <option value="AUTO">Auto</option>
              <option value="SCHEDULE">On schedule</option>
            </Select>
          </FormField>
          {codecommit.trigger === 'SCHEDULE' && (
            <FormField label="Schedule expression" hint="Use rate() or cron() syntax. Example: rate(1 day), cron(0 8 * * ? *)">
              <Input
                type="text"
                placeholder="rate(1 day) or cron(0 0 * * ? *)"
                value={codecommit.schedule || ''}
                onChange={(e) => onCodecommitChange('schedule', e.target.value)}
                disabled={disabled}
              />
            </FormField>
          )}
        </div>
      )}
    </div>
  );
}
