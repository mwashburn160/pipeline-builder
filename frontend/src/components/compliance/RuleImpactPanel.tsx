// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { AlertTriangle, CheckCircle, XCircle } from 'lucide-react';
import { fmtNum } from '@/lib/format';

/** One failing entity from a rule-impact preview. */
interface RuleImpactSample {
  entityId: string;
  entityName: string | null;
  messages: string[];
}

/**
 * Aggregate counts plus up to ten failure samples, as
 * `POST /api/compliance/subscriptions/preview/impact` returns them.
 */
export interface RuleImpact {
  total: number;
  wouldPass: number;
  wouldFail: number;
  /** Entities the preview couldn't evaluate (a derived field it couldn't resolve). */
  notEvaluated: number;
  /** Evaluated entities missing a field the rule reads. */
  fieldAbsent: number;
  samples: RuleImpactSample[];
  /** The org has more entities than the preview evaluates; the counts cover the first `total`. */
  truncated: boolean;
}

/**
 * "If this rule applied to you today, what would fail?" — rendered the same way
 * wherever it is asked.
 *
 * RuleEditor (authoring a rule) and SubscriptionManager (browsing published
 * rules) both show this, and the numbers are the whole point: an author decides
 * whether to publish from the fail count, and a subscriber decides whether to
 * subscribe from it. Two copies of the arithmetic is two chances for one surface
 * to read `wouldFail` where the other reads `total - wouldPass`, and the reader
 * has no way to tell which they are looking at.
 *
 * `samples` is capped server-side, so the count and the list disagree by design
 * on any rule with more than ten failures — hence the explicit "+ N more",
 * computed from `wouldFail` rather than from the list length.
 */
export function RuleImpactPanel({
  impact,
  className = '',
  showPassingState = false,
}: {
  impact: RuleImpact;
  /** Extra classes on the outer panel, for callers that need their own margins. */
  className?: string;
  /** Also say so when nothing would fail. Authoring wants the reassurance; a
   *  browse list would just be noisy, since most rows pass. */
  showPassingState?: boolean;
}): React.ReactElement {
  const hidden = impact.wouldFail - impact.samples.length;
  const evaluated = impact.wouldPass + impact.wouldFail;

  return (
    <div className={`p-3 rounded-lg bg-indigo-50 dark:bg-indigo-900/20 text-sm border border-indigo-200 dark:border-indigo-800 ${className}`.trim()}>
      <div className="flex items-center justify-between mb-2">
        <span className="text-xs font-semibold text-indigo-900 dark:text-indigo-200">Impact on your existing entities</span>
        <span className="text-xs text-fg-muted">
          <span className={impact.wouldFail > 0 ? 'text-danger font-medium' : 'text-success'}>
            {impact.wouldFail}
          </span>
          {' / '}{impact.total}{' would fail'}
        </span>
      </div>
      {impact.samples.length > 0 && (
        <ul className="space-y-1">
          {impact.samples.map((s) => (
            <li key={s.entityId} className="flex items-start gap-1.5 text-xs text-danger">
              <XCircle className="h-3 w-3 shrink-0 mt-0.5" />
              <span>
                <span className="font-medium">{s.entityName ?? s.entityId.slice(0, 8)}</span>
                {s.messages[0] && <span className="text-fg-muted"> — {s.messages[0]}</span>}
              </span>
            </li>
          ))}
          {hidden > 0 && (
            <li className="text-xs text-fg-muted italic">+ {hidden} more</li>
          )}
        </ul>
      )}
      {evaluated > 0 && impact.fieldAbsent === evaluated && (
        <div className="flex items-start gap-1.5 text-xs text-warning-strong mb-1">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
          <span>None of your {evaluated} entities has the field this rule reads, so its result is the same for all of them. Check that it reads the right field.</span>
        </div>
      )}
      {impact.truncated && (
        <div className="text-xs text-fg-muted mb-1">Only the first {fmtNum(impact.total)} entities were evaluated; the counts cover those alone.</div>
      )}
      {impact.notEvaluated > 0 && (
        <div className="text-xs text-fg-muted mb-1">{impact.notEvaluated} could not be evaluated right now and are not counted.</div>
      )}
      {showPassingState && impact.wouldFail === 0 && (
        <div className="flex items-center gap-1.5 text-xs text-success">
          <CheckCircle className="h-3.5 w-3.5" /> No existing entities would fail this rule.
        </div>
      )}
    </div>
  );
}
