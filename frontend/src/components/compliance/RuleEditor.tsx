'use client';

import { RULE_TARGET_IDS, RULE_TARGET_LABELS, RULE_SCOPE_IDS, RULE_SCOPE_META, RULE_SEVERITY_IDS, SEVERITY_CONFIG } from '@/lib/compliance-styles';
import { useState, useId } from 'react';
import { ArrowLeft, Plus, Trash2, FlaskConical, CheckCircle, AlertTriangle, XCircle, BarChart3, Loader2 } from 'lucide-react';
import api from '@/lib/api';
import { expectedUpdatedAtOf, isConcurrencyConflict } from '@/lib/api/concurrency';
import { Checkbox } from '@/components/ui/Checkbox';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { Textarea } from '@/components/ui/Textarea';
import { ErrorAlert } from '@/components/ui/ErrorAlert';
import { ConcurrencyConflictAlert } from '@/components/ui/ConcurrencyConflictAlert';
import { useAuthGuard } from '@/hooks/useAuthGuard';
import { useRowIds } from '@/hooks/useRowIds';
import { useMutation } from '@/hooks/useMutation';
import { RuleImpactPanel, type RuleImpact } from './RuleImpactPanel';
import type { ComplianceRule, ComplianceRuleCreate, ComplianceRuleUpdate, RuleCondition, RuleTarget, RuleSeverity, RuleOperator, RuleConditionMode, RuleScope, ComplianceCheckResult } from '@/types/compliance';
import { formatError } from '@/lib/constants';
import type { VALUELESS_RULE_OPERATORS } from '@pipeline-builder/api-core';
import { RULE_FIELDS, ruleFieldError } from '@pipeline-builder/api-core/wire-vocabulary';
import { EmptyState } from '@/components/ui/EmptyState';
import { localDay, localDayEndIso, localDayStartIso } from '@/lib/local-day';

/** Exhaustive over the wire vocabulary: a new operator is a compile error here, not an editor that can't show it. */
const OPERATOR_LABELS: Record<RuleOperator, string> = {
  eq: 'Equals',
  neq: 'Not equals',
  contains: 'Contains',
  notContains: 'Not contains',
  regex: 'Regex',
  gt: '>',
  gte: '>=',
  lt: '<',
  lte: '<=',
  in: 'In list',
  notIn: 'Not in list',
  exists: 'Exists',
  notExists: 'Not exists',
  notEmpty: 'Not empty',
  countGt: 'Count >',
  countLt: 'Count <',
  lengthGt: 'Length >',
  lengthLt: 'Length <',
};

const OPERATORS = (Object.keys(OPERATOR_LABELS) as RuleOperator[]).map((value) => ({ value, label: OPERATOR_LABELS[value] }));

/** Presence-only operators take no comparison value (exhaustive over api-core's list). */
const VALUELESS: Record<(typeof VALUELESS_RULE_OPERATORS)[number], true> = { exists: true, notExists: true, notEmpty: true };
const NO_VALUE_OPS: ReadonlySet<string> = new Set(Object.keys(VALUELESS));

const safeStringify = (v: unknown): string => {
  try { return JSON.stringify(v); } catch { return String(v); }
};

interface RuleEditorProps {
  rule?: ComplianceRule;
  onSave: (rule: ComplianceRule) => void;
  onCancel: () => void;
}

interface FormState {
  name: string;
  description: string;
  target: RuleTarget;
  scope: RuleScope;
  severity: RuleSeverity;
  priority: number;
  tags: string;
  suppressNotification: boolean;
  propagateToChildren: boolean;
  effectiveFrom: string;
  effectiveUntil: string;
  useConditions: boolean;
  field: string;
  operator: RuleOperator;
  value: string;
  conditionMode: RuleConditionMode;
  conditions: { field: string; operator: RuleOperator; value: string }[];
}

function ruleToForm(rule?: ComplianceRule): FormState {
  if (!rule) {
    return {
      name: '', description: '', target: 'plugin', scope: 'org', severity: 'warning', priority: 0,
      tags: '', suppressNotification: false, propagateToChildren: false, effectiveFrom: '', effectiveUntil: '',
      useConditions: false, field: '', operator: 'eq', value: '',
      conditionMode: 'all', conditions: [],
    };
  }
  const hasConditions = (rule.conditions?.length ?? 0) > 0;
  return {
    name: rule.name,
    description: rule.description || '',
    target: rule.target,
    scope: rule.scope,
    severity: rule.severity,
    priority: rule.priority,
    tags: (rule.tags || []).join(', '),
    suppressNotification: rule.suppressNotification,
    propagateToChildren: rule.propagateToChildren ?? false,
    // The date inputs hold LOCAL days; the stored values are ISO instants.
    effectiveFrom: rule.effectiveFrom ? localDay(new Date(rule.effectiveFrom)) : '',
    effectiveUntil: rule.effectiveUntil ? localDay(new Date(rule.effectiveUntil)) : '',
    useConditions: hasConditions,
    field: rule.field || '',
    operator: rule.operator || 'eq',
    value: rule.value != null ? safeStringify(rule.value) : '',
    conditionMode: rule.conditionMode || 'all',
    conditions: hasConditions
      ? rule.conditions!.map(c => ({ field: c.field, operator: c.operator, value: c.value != null ? safeStringify(c.value) : '' }))
      : [],
  };
}

/**
 * Under a field box: what the field is, or why it isn't one the target has —
 * the same check the API refuses the rule with.
 */
function FieldHint({ id, target, field }: { id: string; target: RuleTarget; field: string }) {
  const trimmed = field.trim();
  if (!trimmed) return null;
  const error = ruleFieldError(target, trimmed);
  if (error) return <p id={id} className="mt-1 text-xs text-danger">{error}</p>;
  const known = RULE_FIELDS[target].find(f => f.path === trimmed);
  return known ? <p id={id} className="mt-1 text-xs text-fg-muted">{known.description}</p> : null;
}

function parseValue(str: string): unknown {
  if (!str) return undefined;
  try { return JSON.parse(str); } catch { return str; }
}

export default function RuleEditor({ rule, onSave, onCancel }: RuleEditorProps) {
  const uid = useId();
  const { isSuperAdmin } = useAuthGuard();
  const [form, setForm] = useState<FormState>(() => ruleToForm(rule));
  const [error, setError] = useState<string | null>(null);
  /** The version of the rule this form edits — the prop, or the reloaded copy
   *  after a concurrency conflict. Its `updatedAt` is sent as `expectedUpdatedAt`. */
  const [baseRule, setBaseRule] = useState<ComplianceRule | undefined>(rule);
  /** A 412: the rule changed since this form loaded it (optimistic concurrency). */
  const [conflict, setConflict] = useState(false);
  const [reloading, setReloading] = useState(false);
  const [dryRunResult, setDryRunResult] = useState<ComplianceCheckResult | null>(null);
  const [dryRunAttrs, setDryRunAttrs] = useState('{}');
  const [impactResult, setImpactResult] = useState<RuleImpact | null>(null);
  const [impactLoading, setImpactLoading] = useState(false);

  const isEdit = !!rule;

  const set = <K extends keyof FormState>(key: K, val: FormState[K]) =>
    setForm(f => ({ ...f, [key]: val }));

  // UI-only row keys, never serialized into the RuleCondition[] sent to the API.
  const { ids: condIds, add: addCondition, remove: removeCondition } = useRowIds(
    form.conditions,
    (next) => set('conditions', next),
    'cond',
  );

  const updateCondition = (idx: number, patch: Partial<{ field: string; operator: RuleOperator; value: string }>) =>
    set('conditions', form.conditions.map((c, i) => i === idx ? { ...c, ...patch } : c));

  // The rule list and the overview's rule count read through the
  // `complianceRules` tag, so a save re-reads them wherever they're mounted.
  const save = useMutation({
    fn: async (): Promise<ComplianceRule> => {
      const tags = form.tags ? form.tags.split(',').map(t => t.trim()).filter(Boolean) : [];
      const conditions: RuleCondition[] | undefined = form.useConditions && form.conditions.length > 0
        ? form.conditions.map(c => ({
          field: c.field, operator: c.operator,
          ...(NO_VALUE_OPS.has(c.operator) ? {} : { value: parseValue(c.value) }),
        }))
        : undefined;

      if (isEdit) {
        const data: ComplianceRuleUpdate = {
          name: form.name,
          description: form.description || undefined,
          severity: form.severity,
          priority: form.priority,
          tags,
          suppressNotification: form.suppressNotification,
          propagateToChildren: form.propagateToChildren,
          // The API takes ISO instants (a bare `YYYY-MM-DD` is a 400): the
          // window runs from the start of its first local day to the end of its last.
          effectiveFrom: form.effectiveFrom ? localDayStartIso(form.effectiveFrom) : null,
          effectiveUntil: form.effectiveUntil ? localDayEndIso(form.effectiveUntil) : null,
          conditionMode: form.useConditions ? form.conditionMode : undefined,
          conditions,
          ...(!form.useConditions ? {
            field: form.field || undefined,
            operator: form.operator,
            value: parseValue(form.value),
          } : {}),
          // The version this edit was based on: a concurrent edit is a 412, not an overwrite.
          expectedUpdatedAt: expectedUpdatedAtOf(baseRule),
        };
        const res = await api.updateComplianceRule(rule.id, data);
        if (!res.success || !res.data) throw new Error('Failed to update rule');
        return res.data.rule;
      } else {
        const data: ComplianceRuleCreate = {
          name: form.name,
          description: form.description || undefined,
          target: form.target,
          scope: isSuperAdmin ? form.scope : undefined,
          severity: form.severity,
          priority: form.priority,
          tags,
          suppressNotification: form.suppressNotification,
          propagateToChildren: form.propagateToChildren,
          effectiveFrom: form.effectiveFrom ? localDayStartIso(form.effectiveFrom) : undefined,
          effectiveUntil: form.effectiveUntil ? localDayEndIso(form.effectiveUntil) : undefined,
          conditionMode: form.useConditions ? form.conditionMode : undefined,
          conditions,
          ...(!form.useConditions ? {
            field: form.field || undefined,
            operator: form.operator,
            value: parseValue(form.value),
          } : {}),
        };
        const res = await api.createComplianceRule(data);
        if (!res.success || !res.data) throw new Error('Failed to create rule');
        return res.data.rule;
      }
    },
    scopeKey: rule?.id,
    invalidates: ['complianceRules'],
    errorFallback: 'An error occurred',
    onError: (err, message) => {
      if (isConcurrencyConflict(err)) setConflict(true);
      else setError(message);
    },
    onSuccess: (saved) => onSave(saved),
  });
  const saving = save.pending;

  // Re-read the rule after a concurrency conflict and reset the form to it.
  const handleReload = async () => {
    if (!rule) return;
    setReloading(true);
    try {
      const res = await api.getComplianceRule(rule.id);
      if (!res.success || !res.data?.rule) throw new Error(res.message || 'Failed to reload rule');
      setBaseRule(res.data.rule);
      setForm(ruleToForm(res.data.rule));
      setConflict(false);
      setError(null);
    } catch (err) {
      setError(formatError(err, 'Failed to reload rule'));
    } finally {
      setReloading(false);
    }
  };

  const handleSubmit = async () => {
    if (!form.name || !form.target) { setError('Name and target are required.'); return; }
    // Don't persist a predicate-less rule: multi-condition mode with no
    // conditions collapses `conditions` to undefined and the single-field
    // branch is skipped, saving a rule that matches nothing.
    if (form.useConditions && form.conditions.length === 0) {
      setError('Add at least one condition, or switch to single-field mode.'); return;
    }
    if (!form.useConditions && !form.field.trim()) {
      setError('A field is required for single-field mode.'); return;
    }
    // The API refuses a field the target's entities don't have; say so here first.
    const fieldError = (form.useConditions ? form.conditions.map(c => c.field) : [form.field])
      .map(f => f.trim()).filter(Boolean).map(f => ruleFieldError(form.target, f)).find(Boolean);
    if (fieldError) { setError(`Unknown field: ${fieldError}`); return; }
    // The API checks each bound alone, so an inverted window saved a rule that
    // is never in effect. `YYYY-MM-DD` strings compare as days.
    if (form.effectiveFrom && form.effectiveUntil && form.effectiveUntil < form.effectiveFrom) {
      setError('Effective until must be on or after Effective from.'); return;
    }

    setError(null);
    setConflict(false);
    await save.run();
  };

  const handleDryRun = async () => {
    setDryRunResult(null);
    setError(null);
    // Parse the JSON separately so a genuine request/server failure isn't
    // mislabelled as "Invalid JSON".
    let attrs: Record<string, unknown>;
    try {
      attrs = JSON.parse(dryRunAttrs);
    } catch {
      setError('Invalid JSON for dry-run attributes');
      return;
    }
    try {
      const res = form.target === 'pipeline'
        ? await api.dryRunPipelineComplianceAttributes(attrs)
        : await api.dryRunPluginCompliance(attrs);
      if (res.success && res.data) setDryRunResult(res.data);
      else setError(res.message || 'Dry-run failed');
    } catch (err) {
      setError(formatError(err, 'Dry-run failed'));
    }
  };

  // Preview how many of the org's existing entities would fail this rule right
  // now. Only available for a saved rule (the API keys off the rule id), so the
  // count reflects the rule's persisted state, not unsaved form edits.
  const handlePreviewImpact = async () => {
    if (!rule) return;
    setImpactLoading(true);
    setImpactResult(null);
    setError(null);
    try {
      const res = await api.previewRuleImpact(rule.id);
      if (res.success && res.data) {
        setImpactResult({
          total: res.data.total,
          wouldPass: res.data.wouldPass,
          wouldFail: res.data.wouldFail,
          notEvaluated: res.data.notEvaluated,
          fieldAbsent: res.data.fieldAbsent,
          samples: res.data.samples,
          truncated: res.data.truncated,
        });
      } else {
        setError(res.message || 'Failed to preview impact');
      }
    } catch (err) {
      setError(formatError(err, 'Failed to preview impact'));
    } finally {
      setImpactLoading(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <button onClick={onCancel} aria-label="Back to rules" className="p-1.5 rounded-lg text-fg-subtle hover:text-fg hover:bg-surface-muted transition-colors">
          <ArrowLeft className="h-5 w-5" />
        </button>
        <h2 className="text-lg font-semibold text-fg">
          {isEdit ? 'Edit Rule' : 'Create Rule'}
        </h2>
      </div>

      <ErrorAlert message={error} />
      <ConcurrencyConflictAlert show={conflict} onReload={() => void handleReload()} reloading={reloading} />

      <div className="space-y-4 p-4 rounded-lg border border-default bg-surface">
        {/* Basic info */}
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label htmlFor="rule-name" className="block text-xs font-medium text-fg-muted mb-1">Name *</label>
            <Input id="rule-name" value={form.name} onChange={e => set('name', e.target.value)} placeholder="Rule name" />
          </div>
          <div>
            <label htmlFor="rule-target" className="block text-xs font-medium text-fg-muted mb-1">Target *</label>
            <Select id="rule-target" value={form.target} onChange={e => set('target', e.target.value as RuleTarget)} disabled={isEdit}>
              {RULE_TARGET_IDS.map((t) => <option key={t} value={t}>{RULE_TARGET_LABELS[t]}</option>)}
            </Select>
          </div>
        </div>
        {isSuperAdmin && (
          <div>
            <label htmlFor="rule-scope" className="block text-xs font-medium text-fg-muted mb-1">Scope</label>
            <Select id="rule-scope" value={form.scope} onChange={e => set('scope', e.target.value as RuleScope)} disabled={isEdit}>
              {RULE_SCOPE_IDS.map((sc) => <option key={sc} value={sc}>{RULE_SCOPE_META[sc].label} — {RULE_SCOPE_META[sc].description}</option>)}
            </Select>
            {isEdit && <p className="mt-1 text-xs text-fg-muted">Scope is set at creation and cannot be changed.</p>}
          </div>
        )}
        <div>
          <label htmlFor="rule-description" className="block text-xs font-medium text-fg-muted mb-1">Description</label>
          <Textarea id="rule-description" value={form.description} onChange={e => set('description', e.target.value)} rows={2} placeholder="Optional description" />
        </div>

        {/* Severity, priority, tags */}
        <div className="grid grid-cols-3 gap-3">
          <div>
            <label htmlFor="rule-severity" className="block text-xs font-medium text-fg-muted mb-1">Severity</label>
            <Select id="rule-severity" value={form.severity} onChange={e => set('severity', e.target.value as RuleSeverity)}>
              {[...RULE_SEVERITY_IDS].reverse().map((sv) => <option key={sv} value={sv}>{SEVERITY_CONFIG[sv].label}</option>)}
            </Select>
          </div>
          <div>
            <label htmlFor="rule-priority" className="block text-xs font-medium text-fg-muted mb-1">Priority</label>
            <Input id="rule-priority" type="number" value={form.priority} onChange={e => set('priority', parseInt(e.target.value) || 0)} />
          </div>
          <div>
            <label htmlFor="rule-tags" className="block text-xs font-medium text-fg-muted mb-1">Tags (comma-separated)</label>
            <Input id="rule-tags" value={form.tags} onChange={e => set('tags', e.target.value)} placeholder="security, naming" />
          </div>
        </div>

        {/* Date range & notification */}
        <div className="grid grid-cols-3 gap-3">
          <div>
            <label htmlFor="rule-effective-from" className="block text-xs font-medium text-fg-muted mb-1">Effective from</label>
            <Input id="rule-effective-from" type="date" value={form.effectiveFrom} max={form.effectiveUntil || undefined} onChange={e => set('effectiveFrom', e.target.value)} />
          </div>
          <div>
            <label htmlFor="rule-effective-until" className="block text-xs font-medium text-fg-muted mb-1">Effective until</label>
            <Input id="rule-effective-until" type="date" value={form.effectiveUntil} min={form.effectiveFrom || undefined} onChange={e => set('effectiveUntil', e.target.value)} />
          </div>
          <div className="flex items-end pb-2">
            <label className="flex items-center gap-2 text-sm text-fg-muted">
              <Checkbox checked={form.suppressNotification} onChange={e => set('suppressNotification', e.target.checked)} />
              Suppress Notification
            </label>
          </div>
          <div className="flex items-end pb-2">
            <label className="flex items-center gap-2 text-sm text-fg-muted" title="Also enforce this rule on team organizations nested under this org">
              <Checkbox checked={form.propagateToChildren} onChange={e => set('propagateToChildren', e.target.checked)} />
              Apply to child teams
            </label>
          </div>
        </div>

        {/* Rule mode toggle */}
        <div className="border-t border-default pt-4">
          <div role="radiogroup" aria-labelledby={`${uid}-rule-mode`} className="flex items-center gap-4 mb-3">
            <span className="text-sm font-medium text-fg-muted" id={`${uid}-rule-mode`}>Rule Mode:</span>
            <label className="flex items-center gap-1.5 text-sm">
              <input type="radio" checked={!form.useConditions} onChange={() => set('useConditions', false)} className="text-brand" />
              Single Field
            </label>
            <label className="flex items-center gap-1.5 text-sm">
              <input type="radio" checked={form.useConditions} onChange={() => set('useConditions', true)} className="text-brand" />
              Multi-Condition
            </label>
          </div>

          <datalist id={`${uid}-fields`}>
            {RULE_FIELDS[form.target].map(f => <option key={f.path} value={f.open ? `${f.path}.` : f.path}>{f.description}</option>)}
          </datalist>
          {!form.useConditions ? (
            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-medium text-fg-muted mb-1" htmlFor={`${uid}-field`}>Field</label>
                <Input id={`${uid}-field`} list={`${uid}-fields`} value={form.field} onChange={e => set('field', e.target.value)} placeholder="e.g. name, computeType" aria-describedby={`${uid}-field-hint`} />
                <FieldHint id={`${uid}-field-hint`} target={form.target} field={form.field} />
              </div>
              <div>
                <label className="block text-xs font-medium text-fg-muted mb-1" htmlFor={`${uid}-operator`}>Operator</label>
                <Select id={`${uid}-operator`} value={form.operator} onChange={e => set('operator', e.target.value as RuleOperator)}>
                  {OPERATORS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                </Select>
              </div>
              {!NO_VALUE_OPS.has(form.operator) && (
                <div>
                  <label className="block text-xs font-medium text-fg-muted mb-1" htmlFor={`${uid}-value-json`}>Value (JSON)</label>
                  <Input id={`${uid}-value-json`} value={form.value} onChange={e => set('value', e.target.value)} placeholder='"required-prefix"' />
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              <div className="flex items-center gap-3">
                <label className="text-xs font-medium text-fg-muted" htmlFor={`${uid}-match`}>Match:</label>
                <Select id={`${uid}-match`} value={form.conditionMode} onChange={e => set('conditionMode', e.target.value as RuleConditionMode)} className="rounded-lg border border-default bg-surface px-2 py-1 text-sm">
                  <option value="all">ALL conditions (AND)</option>
                  <option value="any">ANY condition (OR)</option>
                </Select>
                <Button variant="primary" size="xs" onClick={() => addCondition({ field: '', operator: 'eq', value: '' })}>
                  <Plus className="h-3 w-3" /> Add Condition
                </Button>
              </div>
              {form.conditions.length === 0 && (
                <EmptyState compact title="No conditions yet" description={'Click "Add Condition" to start.'} />
              )}
              {form.conditions.map((cond, idx) => (
                <div key={condIds[idx]} className="flex items-center gap-2 p-2 rounded-lg bg-surface-muted">
                  <div className="flex-1">
                    <Input
                      value={cond.field}
                      list={`${uid}-fields`}
                      onChange={e => updateCondition(idx, { field: e.target.value })}
                      aria-label={`Condition ${idx + 1} field`}
                      aria-describedby={`${uid}-cond-${idx}-hint`}
                      placeholder="Field"
                    />
                    <FieldHint id={`${uid}-cond-${idx}-hint`} target={form.target} field={cond.field} />
                  </div>
                  <Select
                    value={cond.operator}
                    onChange={e => updateCondition(idx, { operator: e.target.value as RuleOperator })}
                    aria-label={`Condition ${idx + 1} operator`}
                    className="rounded border border-default bg-white dark:bg-gray-700 px-2 py-1.5 text-sm"
                  >
                    {OPERATORS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </Select>
                  {!NO_VALUE_OPS.has(cond.operator) && (
                    <Input
                      value={cond.value}
                      onChange={e => updateCondition(idx, { value: e.target.value })}
                      aria-label={`Condition ${idx + 1} value`}
                      className="flex-1"
                      placeholder="Value (JSON)"
                    />
                  )}
                  <button onClick={() => removeCondition(idx)} aria-label={`Remove condition ${idx + 1}`} className="p-1 text-fg-subtle hover:text-danger">
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Dry-run validation */}
        <div className="border-t border-default pt-4">
          <div className="flex items-center gap-2 mb-2">
            <FlaskConical className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
            <span className="text-sm font-medium text-fg-muted">Dry-Run Validation</span>
          </div>
          <div className="flex gap-2">
            <Textarea
              value={dryRunAttrs}
              onChange={e => setDryRunAttrs(e.target.value)}
              className="flex-1 font-mono"
              rows={2}
              placeholder='{"name": "my-plugin", "computeType": "LAMBDA"}'
            />
            <Button variant="indigo" size="sm" onClick={handleDryRun} className="self-end">
              Test
            </Button>
          </div>
          {dryRunResult && (
            <div className="mt-2 p-3 rounded-lg bg-surface-muted text-sm">
              <div className="flex items-center gap-4 mb-2">
                <span className="flex items-center gap-1">
                  {dryRunResult.passed ? <CheckCircle className="h-4 w-4 text-success" /> : <XCircle className="h-4 w-4 text-danger" />}
                  {dryRunResult.passed ? 'Passed' : 'Failed'}
                </span>
                <span className="text-xs text-fg-muted">{dryRunResult.rulesEvaluated} rules evaluated</span>
              </div>
              {dryRunResult.violations.length > 0 && (
                <div className="space-y-1">
                  {dryRunResult.violations.map((v, i) => (
                    <div key={i} className="flex items-center gap-2 text-xs">
                      <XCircle className="h-3 w-3 text-danger shrink-0" />
                      <span className="text-danger">{v.ruleName}: {v.message}</span>
                    </div>
                  ))}
                </div>
              )}
              {dryRunResult.warnings.length > 0 && (
                <div className="space-y-1 mt-1">
                  {dryRunResult.warnings.map((w, i) => (
                    <div key={i} className="flex items-center gap-2 text-xs">
                      <AlertTriangle className="h-3 w-3 text-warning shrink-0" />
                      <span className="text-warning">{w.ruleName}: {w.message}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Impact preview — how many existing org entities the (saved) rule would fail */}
        {isEdit && (
          <div className="border-t border-default pt-4">
            <div className="flex items-center justify-between mb-2">
              <div className="flex items-center gap-2">
                <BarChart3 className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
                <span className="text-sm font-medium text-fg-muted">Impact preview</span>
              </div>
              <Button variant="indigo" size="sm" onClick={handlePreviewImpact} disabled={impactLoading} className="gap-1.5">
                {impactLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <BarChart3 className="h-3.5 w-3.5" />}
                Preview impact
              </Button>
            </div>
            <p className="text-xs text-fg-muted mb-2">
              Counts your existing {form.target}s that would fail this rule as currently saved.
            </p>
            {impactResult && <RuleImpactPanel impact={impactResult} showPassingState />}
          </div>
        )}
      </div>

      {/* Actions */}
      <div className="flex gap-2">
        <Button variant="primary" onClick={handleSubmit} loading={saving}>
          {saving ? 'Saving...' : isEdit ? 'Update Rule' : 'Create Rule'}
        </Button>
        <Button variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
