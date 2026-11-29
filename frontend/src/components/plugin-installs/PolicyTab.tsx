// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useMemo, useState } from 'react';
import { ShieldCheck, X } from 'lucide-react';
import { StepUpModal } from '@/components/admin/StepUpModal';
import { Button } from '@/components/ui/Button';
import { Callout } from '@/components/ui/Callout';
import { Checkbox } from '@/components/ui/Checkbox';
import { ErrorAlert } from '@/components/ui/ErrorAlert';
import { FormField } from '@/components/ui/FormField';
import { Input } from '@/components/ui/Input';
import { LoadingSpinner } from '@/components/ui/Loading';
import { RetryError } from '@/components/ui/RetryError';
import { SectionCard } from '@/components/ui/SectionCard';
import { Select } from '@/components/ui/Select';
import { RelativeTime } from '@/components/ui/RelativeTime';
import { useToast } from '@/components/ui/Toast';
import { useFetch } from '@/hooks/useFetch';
import api from '@/lib/api';
import { formatError } from '@/lib/constants';
import { PUBLISHER_TIERS } from '@pipeline-builder/api-core/wire-vocabulary';
import {
  addBlockedListing, diffPolicy, parseListingRef, parseWarnFixableHigh, policyWarnings, PUBLISHER_TIER_LABELS,
  removeBlockedListing, toggleTier, type TierListKey,
} from '@/lib/plugin-installs';
import type { ConsumptionPolicy, InstallPolicyResponse } from '@/types/plugin-installs';
import { invalidate } from '@/lib/api-cache';

const TIER_LISTS: Array<{ key: TierListKey; label: string; hint: string }> = [
  { key: 'allowedTiers', label: 'Allowed publisher tiers', hint: 'Pipelines may use listings only from these tiers; others are blocked.' },
  { key: 'requireApprovalTiers', label: 'Tiers that need approval to install', hint: 'For allowed tiers: a member’s install becomes a request an approver decides.' },
  { key: 'secretsAllowedTiers', label: 'Tiers that may receive secrets', hint: 'Other tiers get no secrets, even if the plugin declares them.' },
];

/** Shared by the editor and the "in force" summary so they cannot drift. */
const SHADOWING_LABELS: Record<ConsumptionPolicy['shadowing'], string> = {
  allow: 'Allowed silently',
  warn: 'Allowed and flagged',
  deny: 'Refused',
};

/**
 * The org's plugin CONSUMPTION policy: which publisher tiers pipelines
 * may use, which need approval, which get secrets, the advisory block, the
 * vulnerability gates (block rescan-flagged versions, a fixable-High ceiling), whether
 * Official plugins are installed implicitly, and blocked listings.
 * Org-local — it never affects the ecosystem. Editing needs
 * `plugin_installs:manage` and a step-up; a team's policy is merged with its
 * root org's and can only be stricter.
 */
export function PolicyTab({ canManage }: { canManage: boolean }) {
  const toast = useToast();
  // A reply without a policy is a failed read: returning null left the tab on
  // its loading line for good, with no Retry.
  const read = useFetch(async (signal): Promise<InstallPolicyResponse> => {
    const res = await api.getInstallPolicy({ signal });
    if (!res.data) throw new Error(res.message || 'Could not load the plugin policy');
    return res.data;
  }, []);
  const data = read.data;
  const [draft, setDraft] = useState<ConsumptionPolicy | null>(null);
  const [blockInput, setBlockInput] = useState('');
  const [blockError, setBlockError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);

  // The High threshold is typed as text so an empty field (never warn) and a
  // half-typed value are representable; only a whole non-negative number reaches the draft.
  const [maxHighInput, setMaxHighInput] = useState('');
  const [maxHighError, setMaxHighError] = useState<string | null>(null);

  useEffect(() => {
    if (!data) return;
    setDraft(data.policy);
    setMaxHighInput(data.policy.warnFixableHigh == null ? '' : String(data.policy.warnFixableHigh));
    setMaxHighError(null);
  }, [data]);

  const setMaxHigh = (raw: string) => {
    setMaxHighInput(raw);
    const parsed = parseWarnFixableHigh(raw);
    if (parsed === undefined) { setMaxHighError('Enter a whole number of 0 or more, or leave it empty to never raise the warning.'); return; }
    setMaxHighError(null);
    setDraft((d) => (d ? { ...d, warnFixableHigh: parsed } : d));
  };

  const readOnly = !canManage || !data?.canEdit;
  const changes = useMemo(() => (data && draft ? diffPolicy(data.policy, draft) : {}), [data, draft]);
  const dirty = Object.keys(changes).length > 0;
  const warnings = useMemo(() => (draft ? policyWarnings(draft) : []), [draft]);

  const save = async (stepUpToken: string) => {
    try {
      const res = await api.updateInstallPolicy(changes, stepUpToken);
      if (res.data) setDraft(res.data.policy);
      toast.success('Plugin consumption policy saved');
      invalidate.plugins();
      setError(null);
      void read.refetch();
    } catch (e) {
      setError(formatError(e, 'Could not save the policy'));
    } finally {
      setConfirming(false);
    }
  };

  const addBlocked = () => {
    const ref = parseListingRef(blockInput);
    if (!ref) { setBlockError('Enter a listing as publisher/name, e.g. acme/terraform-plan.'); return; }
    setBlockError(null);
    setDraft((d) => (d ? { ...d, blockedListings: addBlockedListing(d.blockedListings, ref) } : d));
    setBlockInput('');
  };

  if (read.error && !data) {
    return <RetryError message={formatError(read.error, 'Could not load the plugin policy')} onRetry={read.refetch} />;
  }
  if (!data || !draft) {
    return <div className="flex items-center gap-2 py-6 text-sm text-fg-muted"><LoadingSpinner size="sm" /> Loading the policy…</div>;
  }

  return (
    <div className="space-y-4" data-testid="policy-tab">
      {error && <ErrorAlert message={error} onDismiss={() => setError(null)} />}
      {data.inheritsFromRoot && (
        <Callout variant="neutral" title="Inherited from your root organization">
          Your root organization&apos;s policy applies here too. Settings below can only make it stricter; the policy in force is summarized at the bottom.
        </Callout>
      )}
      {readOnly && (
        <Callout variant="info">
          {canManage ? 'This policy is managed elsewhere.' : 'Only members with the Manage plugin installs permission can change this policy.'}
        </Callout>
      )}

      <SectionCard icon={ShieldCheck} title="Plugin consumption policy" description="Decides what this organization’s pipelines may use. It never affects other organizations.">
        <div className="space-y-5">
          {TIER_LISTS.map(({ key, label, hint }) => (
            <fieldset key={key} className="space-y-2">
              <legend className="text-sm font-medium text-fg">{label}</legend>
              <p className="text-xs text-fg-muted">{hint}</p>
              <div className="flex flex-wrap gap-4">
                {PUBLISHER_TIERS.map((tier) => (
                  <label key={tier} className="flex items-center gap-2 text-sm text-fg">
                    <Checkbox
                      checked={draft[key].includes(tier)}
                      disabled={readOnly}
                      aria-label={`${label}: ${PUBLISHER_TIER_LABELS[tier]}`}
                      onChange={(e) => setDraft({ ...draft, [key]: toggleTier(draft[key], tier, e.target.checked) })}
                    />
                    {PUBLISHER_TIER_LABELS[tier]}
                  </label>
                ))}
              </div>
            </fieldset>
          ))}

          <div className="grid gap-4 md:grid-cols-2">
            <FormField label="Block on security advisory" hint="Listings with an active advisory at or above this severity stop resolving.">
              <Select
                aria-label="Block on security advisory"
                value={draft.blockOnAdvisory}
                disabled={readOnly}
                onChange={(e) => setDraft({ ...draft, blockOnAdvisory: e.target.value as ConsumptionPolicy['blockOnAdvisory'] })}
              >
                <option value="critical">Critical advisories</option>
                <option value="high">High or critical advisories</option>
                <option value="never">Never block</option>
              </Select>
            </FormField>
            <FormField label="Official plugins" hint="Implicit: every Official plugin is available without installing it.">
              <Select
                aria-label="Official plugins"
                value={draft.officialInstalls}
                disabled={readOnly}
                onChange={(e) => setDraft({ ...draft, officialInstalls: e.target.value as ConsumptionPolicy['officialInstalls'] })}
              >
                <option value="implicit">Installed automatically</option>
                <option value="explicit">Must be installed deliberately</option>
              </Select>
            </FormField>
            <FormField
              label="Name shadowing"
              hint="A plugin here with the same name as one you already resolve — an Official or installed listing, or your parent organization's — overrides it, and pipelines that name it change behaviour without their config changing."
            >
              <Select
                aria-label="Name shadowing"
                value={draft.shadowing}
                disabled={readOnly}
                onChange={(e) => setDraft({ ...draft, shadowing: e.target.value as ConsumptionPolicy['shadowing'] })}
              >
                <option value="allow">Allow silently</option>
                <option value="warn">Allow and flag it</option>
                <option value="deny">Refuse the upload</option>
              </Select>
            </FormField>
          </div>

          <fieldset className="space-y-3" data-testid="policy-vuln-warnings">
            <legend className="text-sm font-medium text-fg">Vulnerability warnings</legend>
            <p className="text-xs text-fg-muted">
              Scan results never stop a pipeline. They raise graded warnings (info, warning, error, critical) at lookup and in notifications; this sets how loud fixable High findings are. Applies to Official, listed and your own plugins alike.
            </p>
            <FormField
              label="Warn above this many fixable High findings"
              hint="A version with more High findings that already have a fix is graded a warning rather than info. 0 warns on any; leave empty to keep them at info."
              error={maxHighError ?? undefined}
              className="max-w-xs"
            >
              <Input
                type="number"
                min={0}
                step={1}
                inputMode="numeric"
                aria-label="Warn above this many fixable High findings"
                placeholder="Never warn"
                value={maxHighInput}
                disabled={readOnly}
                onChange={(e) => setMaxHigh(e.target.value)}
              />
            </FormField>
          </fieldset>

          <fieldset className="space-y-2">
            <legend className="text-sm font-medium text-fg">Blocked listings</legend>
            <p className="text-xs text-fg-muted">Blocked listings don&apos;t resolve for this organization&apos;s pipelines, including Official ones, and can&apos;t be installed.</p>
            {draft.blockedListings.length === 0 ? (
              <p className="text-sm text-fg-subtle">None.</p>
            ) : (
              <ul className="flex flex-wrap gap-2" aria-label="Blocked listings">
                {draft.blockedListings.map((l) => (
                  <li key={`${l.publisher}/${l.name}`} className="inline-flex items-center gap-1 rounded-full border border-default bg-surface-muted px-2 py-0.5 font-mono text-xs text-fg">
                    {l.publisher}/{l.name}
                    {!readOnly && (
                      <button
                        type="button"
                        aria-label={`Unblock ${l.publisher}/${l.name}`}
                        className="rounded p-0.5 text-fg-subtle hover:text-fg"
                        onClick={() => setDraft({ ...draft, blockedListings: removeBlockedListing(draft.blockedListings, l) })}
                      >
                        <X className="h-3 w-3" aria-hidden="true" />
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {!readOnly && (
              <div className="flex max-w-md items-start gap-2">
                <Input
                  aria-label="Block a listing"
                  placeholder="publisher/name"
                  value={blockInput}
                  onChange={(e) => setBlockInput(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addBlocked(); } }}
                />
                <Button variant="secondary" onClick={addBlocked} disabled={!blockInput.trim()}>Block</Button>
              </div>
            )}
            {blockError && <p className="text-xs text-danger-strong">{blockError}</p>}
          </fieldset>

          {warnings.length > 0 && (
            <Callout variant="warning" title="Check before saving">
              <ul className="list-disc space-y-1 pl-4">{warnings.map((w) => <li key={w}>{w}</li>)}</ul>
            </Callout>
          )}

          {!readOnly && (
            <div className="flex items-center justify-end gap-2">
              <Button
                variant="secondary"
                disabled={!dirty && !maxHighError}
                onClick={() => {
                  setDraft(data.policy);
                  setMaxHighInput(data.policy.warnFixableHigh == null ? '' : String(data.policy.warnFixableHigh));
                  setMaxHighError(null);
                }}
              >
                Discard changes
              </Button>
              <Button disabled={!dirty || !!maxHighError} onClick={() => setConfirming(true)}>Save policy</Button>
            </div>
          )}
          {data.updatedAt && (
            <p className="text-xs text-fg-subtle">
              Last changed <RelativeTime value={data.updatedAt} />{data.updatedBy ? ` by ${data.updatedBy}` : ''}.
            </p>
          )}
        </div>
      </SectionCard>

      {data.inheritsFromRoot && <EffectivePolicy policy={data.effective} />}

      {confirming && (
        <StepUpModal
          title="Save the plugin consumption policy?"
          action="Change which plugins this organization's pipelines may use"
          details={<p>The new policy applies to every synth from now on, including pipelines already deployed when they next synthesize.</p>}
          onConfirmed={save}
          onClose={() => setConfirming(false)}
        />
      )}
    </div>
  );
}

/** The policy in force after team inheritance (read-only summary). */
function EffectivePolicy({ policy }: { policy: ConsumptionPolicy }) {
  const tiers = (list: ConsumptionPolicy['allowedTiers']) => (list.length ? list.map((t) => PUBLISHER_TIER_LABELS[t]).join(', ') : 'none');
  return (
    <SectionCard title="In force for this team" description="Your root organization’s policy merged with this team’s — the stricter setting wins.">
      <dl className="grid gap-2 text-sm md:grid-cols-2" data-testid="effective-policy">
        <div><dt className="text-fg-muted">Allowed tiers</dt><dd className="text-fg">{tiers(policy.allowedTiers)}</dd></div>
        <div><dt className="text-fg-muted">Need approval</dt><dd className="text-fg">{tiers(policy.requireApprovalTiers)}</dd></div>
        <div><dt className="text-fg-muted">May receive secrets</dt><dd className="text-fg">{tiers(policy.secretsAllowedTiers)}</dd></div>
        <div><dt className="text-fg-muted">Block on advisory</dt><dd className="text-fg">{policy.blockOnAdvisory}</dd></div>
        <div><dt className="text-fg-muted">Official plugins</dt><dd className="text-fg">{policy.officialInstalls === 'implicit' ? 'Installed automatically' : 'Must be installed'}</dd></div>
        <div><dt className="text-fg-muted">Warn above fixable High findings</dt><dd className="text-fg">{policy.warnFixableHigh ?? 'Never warn'}</dd></div>
        <div><dt className="text-fg-muted">Name shadowing</dt><dd className="text-fg">{SHADOWING_LABELS[policy.shadowing]}</dd></div>
        <div><dt className="text-fg-muted">Blocked listings</dt><dd className="font-mono text-fg">{policy.blockedListings.map((l) => `${l.publisher}/${l.name}`).join(', ') || 'none'}</dd></div>
      </dl>
    </SectionCard>
  );
}
