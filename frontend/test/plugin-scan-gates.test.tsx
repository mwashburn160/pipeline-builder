// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The scan gates in the dashboard:
 *  - vulnerability badges show Critical / High as FIXABLE / TOTAL, "Unscanned"
 *    for a version stored without a scan, and "Flagged by rescan" with the top
 *    CVEs and their fixed versions. WHICH severities gate is a deployment
 *    choice (`PLUGIN_VULN_FAIL_ON`: `critical` by default, `high` for both), so
 *    the colouring reads the flag's own `failOn` — this header used to say "the
 *    gates count fixable Criticals only", which stopped being true when the
 *    threshold became configurable, and the default kept every case green;
 *  - a failed build explains IMAGE_SCAN_UNAVAILABLE and PLUGIN_VULN_GATE in
 *    plain words, listing each blocking CVE with its fix;
 *  - the pipeline editor previews lookup's severity-graded warnings (VULN_FLAGGED,
 *    VULN_KEV, VULN_UPGRADE_AVAILABLE with its suggested version, …), loudest
 *    first. Vulnerability state never refuses a pipeline, so nothing says "blocked".
 */
import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { act, render, screen, waitFor, within } from '@testing-library/react';

const lookupPlugin = jest.fn<AnyFn>();
const listVulnWaivers = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    lookupPlugin: (...a: unknown[]) => lookupPlugin(...a),
    listVulnWaivers: (...a: unknown[]) => listVulnWaivers(...a),
  },
}));

import { VulnSummary } from '../src/components/plugin/VulnSummary';
import { VulnWaiverNotice } from '../src/components/plugin/VulnWaiverNotice';
import { BuildFailureMessage } from '../src/components/plugin/BuildFailureMessage';
import { PluginResolutionWarnings } from '../src/components/pipeline/editors/PluginResolutionWarnings';
import { FailedJobsTable } from '../src/components/build-queue/FailedJobsTable';
import { ApiError } from '../src/lib/api/errors';
import { clearQueryCache } from '../src/lib/query-cache';
import { buildFailureInfo, describeFinding, normalizeScanFlag, normalizeVulnFindings } from '../src/lib/plugin-vulns';
import { at } from './helpers/at';

/** The system org — the only owner a waiver covers. */
const SYS = '000000000000000000000001';

/** The flag as the plugin service stores it (api-core `PluginScanFlag`). */
const FLAG = {
  gated: 2,
  high: 1,
  maxFindings: 0,
  findings: [
    { id: 'CVE-2026-0001', severity: 'critical', packageName: 'openssl', packageVersion: '3.0.1', packageType: 'deb', purl: 'pkg:deb/debian/openssl@3.0.1', locations: [{ path: '/var/lib/dpkg/status', layerID: 'sha256:base' }], fixedIn: ['3.0.2'] },
    { id: 'GHSA-aaaa-bbbb-cccc', severity: 'high', packageName: 'lodash', packageVersion: '4.17.0', packageType: 'npm', purl: 'pkg:npm/lodash@4.17.0', locations: [{ path: '/app/node_modules/lodash/package.json', layerID: 'sha256:app' }], fixedIn: [] },
  ],
};

beforeEach(() => {
  jest.clearAllMocks();
  clearQueryCache();
});

describe('plugin-vulns helpers', () => {
  it('normalizes the stored flag and words a finding like the server does', () => {
    const flag = normalizeScanFlag(FLAG)!;
    expect(flag.gated).toBe(2);
    expect(flag.findings.map(describeFinding)).toEqual([
      'CVE-2026-0001 (openssl@3.0.1 → 3.0.2)',
      'GHSA-aaaa-bbbb-cccc (lodash@4.17.0 (no fix))',
    ]);
    expect(normalizeScanFlag(null)).toBeNull();
    expect(normalizeVulnFindings([{ cve: 'CVE-1', fixedIn: '1.0.1, 1.1.0' }, { nope: true }, 'x'])).toEqual([
      { id: 'CVE-1', severity: 'Unknown', package: null, packageVersion: null, fixedIn: ['1.0.1', '1.1.0'], packageType: null, purl: null, locations: [] },
    ]);
  });

  it('keeps the package type, purl, locations and KEV mark remediation needs', () => {
    const [f] = normalizeVulnFindings([{
      id: 'CVE-9', severity: 'critical', packageName: 'openssl', packageVersion: '3.0.1', fixedIn: ['3.0.2'],
      packageType: ' DEB ', purl: 'pkg:deb/debian/openssl@3.0.1', kev: true,
      locations: [{ path: '/var/lib/dpkg/status', layerID: 'sha256:base' }, { layerID: 'no-path' }],
    }, { id: 'CVE-10', packageType: 'conan' }]).slice(0, 1);
    expect(f).toMatchObject({
      packageType: 'deb', purl: 'pkg:deb/debian/openssl@3.0.1', kev: true,
      locations: [{ path: '/var/lib/dpkg/status', layerID: 'sha256:base' }],
    });
    // An uncatalogued grype type is `other` (always the owner's), never dropped.
    expect(at(normalizeVulnFindings([{ id: 'CVE-10', packageType: 'conan' }]), 0).packageType).toBe('other');
  });

  it('recognizes the scan-gate codes from the event data or, failing that, the message', () => {
    expect(buildFailureInfo({ message: 'Build failed', data: { code: 'PLUGIN_VULN_GATE', findings: FLAG.findings } })).toMatchObject({
      code: 'PLUGIN_VULN_GATE', findings: [expect.objectContaining({ id: 'CVE-2026-0001' }), expect.objectContaining({ fixedIn: [] })],
    });
    expect(buildFailureInfo({ message: 'Build failed (error): IMAGE_SCAN_UNAVAILABLE: grype timed out' }).code).toBe('IMAGE_SCAN_UNAVAILABLE');
    expect(buildFailureInfo({ message: 'Build failed (exit code 1)' })).toMatchObject({ code: null, message: 'Build failed (exit code 1)' });
  });
});

describe('VulnSummary', () => {
  it('shows fixable vs total for Critical and High', () => {
    render(<VulnSummary facts={{ vulnCritical: 5, vulnHigh: 3, vulnCriticalFixable: 2, vulnHighFixable: 0, scannedAt: '2026-09-20T00:00:00Z' }} />);
    expect(screen.getByTestId('vuln-critical')).toHaveTextContent('2 fixable / 5 Critical');
    expect(screen.getByTestId('vuln-high')).toHaveTextContent('0 fixable / 3 High');
    expect(screen.queryByTestId('vuln-unscanned')).not.toBeInTheDocument();
  });

  it('falls back to the total alone when the fixable count is unknown', () => {
    render(<VulnSummary facts={{ vulnCritical: 1, vulnHigh: 0 }} />);
    expect(screen.getByTestId('vuln-critical')).toHaveTextContent(/^1 Critical$/);
  });

  it('marks a version stored without a scan as Unscanned', () => {
    render(<VulnSummary facts={{ vulnCritical: null, vulnHigh: null }} />);
    expect(screen.getByTestId('vuln-unscanned')).toHaveTextContent('Unscanned');
  });

  it('says clean when there is nothing Critical or High, and stays quiet in dense lists', () => {
    const { unmount } = render(<VulnSummary facts={{ vulnCritical: 0, vulnHigh: 0, vulnCriticalFixable: 0, vulnHighFixable: 0 }} />);
    expect(screen.getByTestId('vuln-clean')).toBeInTheDocument();
    unmount();
    const { container } = render(<VulnSummary facts={{ vulnCritical: 0, vulnHigh: 0 }} quiet />);
    expect(container).toBeEmptyDOMElement();
  });

  it('flags a rescan finding, with the top CVEs and fixed versions', () => {
    render(<VulnSummary facts={{ vulnCritical: 2, vulnHigh: 1, vulnCriticalFixable: 2, vulnHighFixable: 1, scanFlaggedAt: '2026-09-21T00:00:00Z', scanFlag: FLAG }} details />);
    const badge = screen.getByTestId('vuln-flagged');
    expect(badge).toHaveTextContent('Flagged by rescan');
    expect(badge).toHaveAttribute('title', expect.stringContaining('CVE-2026-0001 (openssl@3.0.1 → 3.0.2)'));
    const list = screen.getByTestId('vuln-flag-findings');
    expect(within(list).getByText('CVE-2026-0001 (openssl@3.0.1 → 3.0.2)')).toBeInTheDocument();
    expect(within(list).getByText('GHSA-aaaa-bbbb-cccc (lodash@4.17.0 (no fix))')).toBeInTheDocument();
  });

  it('flags a public version that carries only the flag time', () => {
    render(<VulnSummary facts={{ vulnCritical: 1, vulnHigh: 0, vulnCriticalFixable: 1, scanFlaggedAt: '2026-09-21T00:00:00Z' }} details />);
    expect(screen.getByTestId('vuln-flagged')).toHaveAttribute('title', expect.stringMatching(/gated findings \(Critical\)/));
    expect(screen.queryByTestId('vuln-flag-findings')).not.toBeInTheDocument();
  });

  it('shows the flag even in quiet mode', () => {
    render(<VulnSummary facts={{ vulnCritical: 0, vulnHigh: 0, scanFlaggedAt: '2026-09-21T00:00:00Z', scanFlag: FLAG }} quiet />);
    expect(screen.getByTestId('vuln-flagged')).toBeInTheDocument();
  });
});

describe('BuildFailureMessage', () => {
  it('explains an image that could not be scanned', () => {
    render(<BuildFailureMessage event={{ message: 'Build failed (error): image could not be scanned', data: { code: 'IMAGE_SCAN_UNAVAILABLE' } }} />);
    const box = screen.getByTestId('build-failure-IMAGE_SCAN_UNAVAILABLE');
    expect(screen.getByText('The image could not be scanned')).toBeInTheDocument();
    expect(box).toHaveTextContent(/nothing was saved/i);
  });

  it('lists each blocking CVE with its fix for PLUGIN_VULN_GATE', () => {
    // The build stream's shape: the typed code plus the AppError's details.
    render(<BuildFailureMessage event={{ message: 'Build failed (error): PLUGIN_VULN_GATE: …', data: { code: 'PLUGIN_VULN_GATE', details: { gated: 1, high: 0, maxFindings: 0, failOn: 'critical', findings: FLAG.findings } } }} />);
    // `failOn` from the details wins over the findings: the fixable High listed
    // beside the Critical must not relabel a Critical-only gate.
    expect(screen.getByText('Blocked by Critical vulnerabilities')).toBeInTheDocument();
    const list = screen.getByRole('list', { name: /blocking vulnerabilities/i });
    expect(within(list).getByText('CVE-2026-0001 (openssl@3.0.1 → 3.0.2)')).toBeInTheDocument();
  });

  it('falls back to the server text for a gate failure without structured findings', () => {
    render(<BuildFailureMessage event={{ message: 'PLUGIN_VULN_GATE: CVE-9 (zlib@1.2 → 1.3)' }} />);
    expect(screen.getByTestId('build-failure-PLUGIN_VULN_GATE')).toHaveTextContent('CVE-9 (zlib@1.2 → 1.3)');
  });

  it('shows any other failure as the server wrote it', () => {
    render(<BuildFailureMessage event={{ message: 'Build failed (exit code 2)\nLast 1 log line(s):\nnpm ERR!' }} />);
    expect(screen.getByTestId('build-failure-message')).toHaveTextContent('Build failed (exit code 2)');
  });

  it('does NOT offer Retry on a vuln-gate refusal, which cannot succeed', () => {
    // The gate is terminal on the IMAGE: the same digest is scanned against the
    // same findings and refused identically every time, so a Retry button is an
    // action that looks like it might work and cannot. The row carries the way
    // forward instead.
    render(
      <FailedJobsTable
        jobs={[{ id: 'j1', pluginName: 'artillery', version: '1.0.0', error: 'PLUGIN_VULN_GATE: 2 fixable Critical', attemptsMade: 1, maxAttempts: 3, failedAt: '2026-09-21T00:00:00Z' }]}
        pagination={{ offset: 0, limit: 25, total: 1 }}
        onPageChange={() => {}}
        title="Failed builds"
        onAction={() => {}}
        actionLabel="Retry"
      />,
    );
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
    expect(screen.getByText('Upload a patched build')).toBeInTheDocument();
  });

  it('KEEPS Retry when the scanner was merely unreachable', () => {
    // IMAGE_SCAN_UNAVAILABLE is the opposite case — the same image really can
    // pass once the scanner is back, so suppressing Retry there would strand it.
    render(
      <FailedJobsTable
        jobs={[{ id: 'j2', pluginName: 'artillery', version: '1.0.0', error: 'IMAGE_SCAN_UNAVAILABLE: image could not be scanned', attemptsMade: 3, maxAttempts: 3, failedAt: '2026-09-21T00:00:00Z' }]}
        pagination={{ offset: 0, limit: 25, total: 1 }}
        onPageChange={() => {}}
        title="Failed builds"
        onAction={() => {}}
        actionLabel="Retry"
      />,
    );
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });

  it('names an ACTIVE waiver on a blocked build, so a non-applying one is visible', async () => {
    listVulnWaivers.mockResolvedValue({ success: true, data: { systemOrgId: SYS, systemOrgOnly: true, waivers: [
      { plugin: 'artillery', packages: ['chromium'], expires: '2099-12-31T23:59:59.999Z', expired: false },
    ] } });
    render(<BuildFailureMessage pluginName="artillery" orgId={SYS} event={{ message: 'PLUGIN_VULN_GATE: 1 fixable Critical finding (at most 0 allowed).' }} />);
    const note = await screen.findByTestId('vuln-waiver-notice');
    expect(note).toHaveTextContent('exemption is active for chromium');
  });

  it('says so when the waiver has EXPIRED, which is why the findings count again', async () => {
    listVulnWaivers.mockResolvedValue({ success: true, data: { systemOrgId: SYS, systemOrgOnly: true, waivers: [
      { plugin: 'artillery', packages: ['chromium'], expires: '2020-01-01T23:59:59.999Z', expired: true },
    ] } });
    render(<BuildFailureMessage pluginName="artillery" orgId={SYS} event={{ message: 'PLUGIN_VULN_GATE: 1 fixable Critical finding (at most 0 allowed).' }} />);
    expect(await screen.findByTestId('vuln-waiver-notice')).toHaveTextContent('EXPIRED');
  });

  it('shows no waiver note for a plugin that has none', async () => {
    listVulnWaivers.mockResolvedValue({ success: true, data: { systemOrgId: SYS, systemOrgOnly: true, waivers: [
      { plugin: 'playwright', packages: ['firefox'], expires: '2099-12-31T23:59:59.999Z', expired: false },
    ] } });
    render(<BuildFailureMessage pluginName="artillery" orgId={SYS} event={{ message: 'PLUGIN_VULN_GATE: 1 fixable Critical finding (at most 0 allowed).' }} />);
    await waitFor(() => expect(listVulnWaivers).toHaveBeenCalled());
    expect(screen.queryByTestId('vuln-waiver-notice')).not.toBeInTheDocument();
  });

  it('names the exemption on a version that PASSED under one', async () => {
    // The dangerous case: a build the waiver let through looks exactly like a
    // clean one, and nobody goes looking for an exemption they cannot see.
    listVulnWaivers.mockResolvedValue({ success: true, data: { systemOrgId: SYS, systemOrgOnly: true, waivers: [
      { plugin: 'artillery', packages: ['chromium'], expires: '2099-12-31T23:59:59.999Z', expired: false },
    ] } });
    render(<><VulnSummary facts={{ vulnCritical: 0, vulnHigh: 0 }} details /><VulnWaiverNotice pluginName="artillery" orgId={SYS} /></>);
    expect(screen.getByTestId('vuln-clean')).toBeInTheDocument();
    expect(await screen.findByTestId('vuln-waiver-notice')).toHaveTextContent('exemption is active for chromium');
  });

  it('says which version a pinned waiver covers', async () => {
    listVulnWaivers.mockResolvedValue({ success: true, data: { systemOrgId: SYS, systemOrgOnly: true, waivers: [
      { plugin: 'artillery', version: '2.0.34', packages: ['chromium'], expires: '2099-12-31T23:59:59.999Z', expired: false },
    ] } });
    render(<VulnWaiverNotice pluginName="artillery" orgId={SYS} />);
    expect(await screen.findByTestId('vuln-waiver-notice')).toHaveTextContent('version 2.0.34 only');
  });

  it('claims no exemption for a TENANT plugin that shares an Official plugin\'s name', async () => {
    // Waivers are keyed by name but cover system-org plugins only.
    listVulnWaivers.mockResolvedValue({ success: true, data: { systemOrgId: SYS, systemOrgOnly: true, waivers: [
      { plugin: 'artillery', packages: ['chromium'], expires: '2099-12-31T23:59:59.999Z', expired: false, allPlugins: false },
      { plugin: '*', packages: ['CVE-2026-1'], expires: '2099-12-31T23:59:59.999Z', expired: false, allPlugins: true },
    ] } });
    render(<VulnWaiverNotice pluginName="artillery" orgId="0000000000000000000000aa" />);
    await waitFor(() => expect(listVulnWaivers).toHaveBeenCalled());
    expect(screen.queryByTestId('vuln-waiver-notice')).not.toBeInTheDocument();
  });

  it('applies a fleet-wide `*` waiver to every system-org plugin', async () => {
    listVulnWaivers.mockResolvedValue({ success: true, data: { systemOrgId: SYS, systemOrgOnly: true, waivers: [
      { plugin: '*', packages: ['CVE-2026-1'], expires: '2099-12-31T23:59:59.999Z', expired: false, allPlugins: true },
    ] } });
    render(<VulnWaiverNotice pluginName="trivy" orgId={SYS} />);
    expect(await screen.findByTestId('vuln-waiver-notice')).toHaveTextContent('every Official plugin');
  });

  it('labels a scan-gate refusal in the failed-builds table', () => {
    render(
      <FailedJobsTable
        jobs={[{ id: 'j1', pluginName: 'trivy', version: '1.0.0', error: 'PLUGIN_VULN_GATE: 2 fixable Critical', attemptsMade: 1, maxAttempts: 3, failedAt: '2026-09-21T00:00:00Z' }]}
        pagination={{ offset: 0, limit: 25, total: 1 }}
        onPageChange={() => {}}
        title="Failed builds"
      />,
    );
    expect(screen.getByText('Blocked by Critical vulnerabilities')).toBeInTheDocument();
  });
});

describe('PluginResolutionWarnings (pipeline editor)', () => {
  it('shows lookup\'s VULN_FLAGGED warning and ignores the rest', async () => {
    lookupPlugin.mockResolvedValue({
      success: true,
      data: {
        plugin: { id: 'p1', name: 'trivy', version: '1.4.0' },
        warnings: [
          { code: 'PLUGIN_DEPRECATED', message: 'Plugin trivy@1.4.0 is deprecated.' },
          { code: 'VULN_FLAGGED', plugin: 'trivy', version: '1.4.0', gated: 2, high: 1, message: 'trivy@1.4.0 has 2 fixable Critical findings — rebuild or upgrade', findings: FLAG.findings },
        ],
      },
    });
    render(<PluginResolutionWarnings name="trivy" version="^1" />);
    const warning = await screen.findByTestId('plugin-vuln-flagged');
    expect(warning).toHaveTextContent('trivy@1.4.0 has 2 fixable Critical findings — rebuild or upgrade');
    expect(warning).toHaveTextContent('CVE-2026-0001 (openssl@3.0.1 → 3.0.2)');
    expect(screen.queryByText(/deprecated/)).not.toBeInTheDocument();
    expect(lookupPlugin).toHaveBeenCalledWith({ name: 'trivy', version: '^1' }, expect.anything());
  });

  it('grades each warning by severity, loudest first, and shows the suggested version', async () => {
    lookupPlugin.mockResolvedValue({
      success: true,
      data: {
        plugin: { id: 'p1', name: 'trivy', version: '1.4.0' },
        severity: 'critical',
        warnings: [
          { code: 'VULN_UPGRADE_AVAILABLE', severity: 'info', message: 'trivy@1.4.0 is flagged and your pin keeps the pipeline on it.', suggestedVersion: '1.5.2' },
          { code: 'VULN_HIGH_FIXABLE', severity: 'warning', message: 'trivy@1.4.0 has 3 fixable High findings.' },
          { code: 'VULN_KEV', severity: 'critical', message: 'trivy@1.4.0 has a finding on the CISA KEV list.' },
          { code: 'VULN_CRITICAL_FIXABLE', severity: 'error', message: 'trivy@1.4.0 has 1 fixable Critical finding.' },
        ],
      },
    });
    render(<PluginResolutionWarnings name="trivy" version="1.4.0" />);
    const upgrade = await screen.findByTestId('plugin-vuln-vuln-upgrade-available');
    expect(upgrade).toHaveTextContent('Upgrade available');
    expect(within(upgrade).getByTestId('plugin-vuln-suggested')).toHaveTextContent('1.5.2');
    const items = within(screen.getByTestId('plugin-resolution-warnings')).getAllByRole('listitem');
    expect(items.map((i) => i.getAttribute('data-severity'))).toEqual(['critical', 'error', 'warning', 'info']);
    expect(items[0]).toHaveTextContent('Known exploited');
    expect(screen.queryByText(/blocked/i)).not.toBeInTheDocument();
  });

  it('previews the scan-freshness and compliance warnings with a heading each', async () => {
    lookupPlugin.mockResolvedValue({
      success: true,
      data: {
        plugin: { id: 'p2', name: 'grype', version: '2.0.0' },
        warnings: [
          { code: 'SCAN_STALE', severity: 'warning', message: 'Plugin grype@2.0.0 was last scanned 5 days ago.' },
          { code: 'UNSCANNED', severity: 'warning', message: 'Plugin grype@2.0.0 has never been scanned for vulnerabilities.' },
          { code: 'COMPLIANCE_VULN_RULE', severity: 'error', message: 'grype@2.0.0: no Highs allowed' },
          { code: 'COMPLIANCE_UNAVAILABLE', severity: 'info', message: 'Your organization\'s plugin vulnerability rules could not be checked.' },
        ],
      },
    });
    render(<PluginResolutionWarnings name="grype" version="2.0.0" />);
    expect(await screen.findByTestId('plugin-vuln-scan-stale')).toHaveTextContent('Scan out of date: Plugin grype@2.0.0 was last scanned 5 days ago.');
    expect(screen.getByTestId('plugin-vuln-unscanned')).toHaveTextContent('Never scanned');
    expect(screen.getByTestId('plugin-vuln-compliance-vuln-rule')).toHaveTextContent('Compliance rule: grype@2.0.0: no Highs allowed');
    expect(screen.getByTestId('plugin-vuln-compliance-unavailable')).toHaveTextContent('Compliance check unavailable');
    // Loudest first: the block-mode compliance rule (error) leads.
    const items = within(screen.getByTestId('plugin-resolution-warnings')).getAllByRole('listitem');
    expect(items[0]).toHaveAttribute('data-testid', 'plugin-vuln-compliance-vuln-rule');
  });

  it('stays silent for other refusals, and makes no call without a name', async () => {
    lookupPlugin.mockRejectedValue(new ApiError('Plugin not found', 404, 'NOT_FOUND'));
    const { container, rerender } = render(<PluginResolutionWarnings name="nope" />);
    // Let the debounced lookup fire and its 404 land before asserting, so the
    // refusal's state update belongs to this test rather than to whatever runs
    // after it.
    await waitFor(() => expect(lookupPlugin).toHaveBeenCalledWith({ name: 'nope' }, expect.anything()));
    await act(async () => { await Promise.resolve(); });
    expect(container).toBeEmptyDOMElement();
    lookupPlugin.mockClear();
    rerender(<PluginResolutionWarnings name="" />);
    expect(lookupPlugin).not.toHaveBeenCalled();
  });
});

describe('capacity refusals are not read as build defects', () => {
  it('explains a slot timeout as a WAIT, with no purchase and nothing to fix', () => {
    // This refusal arrived with no reason at all before, and once a credit
    // budget sits on the same page a silent wait gets blamed on the quota.
    const info = buildFailureInfo({
      message: 'No build slot after 1800s: this organization is at its limit of 3 concurrent standard builds.',
      data: { code: 'SERVICE_UNAVAILABLE', details: { slotDelays: 181, waitedMs: 1_810_000, buildClass: 'standard', maxBuildsPerOrg: 3 } },
    });

    expect(info.code).toBe('BUILD_SLOT_TIMEOUT');
    expect(info.title).toBe('No build slot was free in time');
    expect(info.message).toContain('3 standard builds');
    expect(info.message).toContain('nothing to buy');
    // The other class is the actual alternative, and it is named.
    expect(info.message).toContain('flexible class');
  });

  it('points a batch timeout at the standard class, not at batch again', () => {
    const info = buildFailureInfo({
      message: 'No build slot',
      data: { code: 'SERVICE_UNAVAILABLE', details: { buildClass: 'flexible', maxBuildsPerOrg: 6 } },
    });
    expect(info.message).toContain('6 flexible builds');
    expect(info.message).toContain('standard class');
  });

  it('leaves an ordinary 503 alone, so only the slot refusal takes this branch', () => {
    // Recognised from the typed details (`maxBuildsPerOrg`), never from prose:
    // a registry timeout is also a SERVICE_UNAVAILABLE and is not a slot wait.
    const info = buildFailureInfo({
      message: 'Object storage unavailable',
      data: { code: 'SERVICE_UNAVAILABLE' },
    });
    expect(info.code).toBeNull();
    expect(info.message).toBe('Object storage unavailable');
  });
});
