// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { downloadReport, executiveSummary, serializeReport } from '../../apps/dashboard/src/pages/morning-report-export.js';
import { dashboardFixture } from './dashboard-fixture.js';

function snapshot() {
  const { report, evidenceValidation: validation } = dashboardFixture().report;
  if (!report) throw new Error('Missing report');
  report.executiveSummary = '<script>alert(1)</script> recorded';
  report.shiftRecommendedActions = ['Review timeout'];
  report.regressionSummary = { total: 1, passed: 0, failed: 1, timedOut: 1, consecutiveFailures: 1,
    recoveredAfterFailure: false, lastPassedAtUtc: null, checks: [{ timestamp: report.startedAtUtc, durationMs: 900,
      exitCode: 1, timedOut: true, counts: null, diagnosticTail: '[REDACTED] runner output' }] };
  const repair = report.fixedIncidents[0];
  if (repair) repair.unifiedDiff = '+<img src=x onerror=alert(1)>';
  return { report, mode: 'REPLAY' as const, validation };
}

it('exports recorded health, source, decisions, and safely renders summaries and diffs', () => {
  const data = snapshot();
  expect(executiveSummary(data)).toContain('Review timeout');
  expect(executiveSummary(data)).toContain(data.report.executiveSummary);
  const markdown = serializeReport(data, 'md');
  expect(markdown).toContain('Timed out');
  expect(markdown).toContain('&lt;script&gt;');
  expect(markdown).toContain('Proposed diffs');
  const html = serializeReport(data, 'html');
  expect(html).toContain('@media print');
  expect(html).toContain('<details>');
  expect(html).toContain('&lt;img');
  expect(html).toContain('[REDACTED] runner output');
  expect(html).not.toMatch(/<(?:script|img)\b/);
  expect(JSON.parse(serializeReport(data, 'json'))).toMatchObject({ dashboardMode: 'REPLAY', report: data.report });
});

it('downloads a named blob and revokes the object URL', () => {
  const createObjectURL = vi.fn(() => 'blob:report');
  const revokeObjectURL = vi.fn();
  vi.stubGlobal('URL', { createObjectURL, revokeObjectURL });
  vi.useFakeTimers();
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    expect(this.download).toMatch(/^nightops-morning-report-replay-.*\.md$/);
    expect(this.getAttribute('href')).toBe('blob:report');
  });
  try {
    downloadReport(snapshot(), 'md');
    expect(createObjectURL).toHaveBeenCalledWith(expect.any(Blob));
    expect(click).toHaveBeenCalledOnce();
    expect(document.querySelector('a[download]')).toBeNull();
    vi.runAllTimers();
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:report');
  } finally { click.mockRestore(); vi.useRealTimers(); vi.unstubAllGlobals(); }
});
