import { useId, useState } from 'react';
import type { EvidencePassport } from '../api/types.js';
import { SafeLink, duration, time, unknown } from './ui.js';

type Provenance = 'Verified Fact' | 'AI Assessment' | 'Missing Evidence' | 'Simulated (DEMO)' | 'Human Decision';
type Fact = readonly [label: string, value: string | number | null | undefined];
type Detail = { title: string; present: boolean; summary?: string; facts?: readonly Fact[];
  groups?: ReadonlyArray<readonly [label: string, items: string[]]>; link?: string | null; code?: string[];
  kind?: 'AI Assessment' | 'Human Decision' };

const checksDisplay = (value: boolean | null) => value === null ? unknown : value ? 'Passed' : 'Failed';

function questions(p: EvidencePassport, humanDecision: boolean): Detail[] {
  const { whatFailed: failure, evidenceCollected: evidence, rootCause: root, tirionOutput: tirion, testsBefore: before,
    testsAfter: after, sonarReport: sonar, interruptionHistory: interruption, nextDeveloperAction: action } = p;
  const snapshot = evidence.sonarSnapshotBefore;
  return [
    { title: 'What failed?', present: Boolean(failure.summary), summary: failure.summary, facts: [
      ['Category', failure.category], ['Workflow', failure.workflowName], ['Workflow run ID', failure.workflowRunId], ['Failed job', failure.failedJobName],
    ], groups: [['SonarQube issue keys', failure.sonarIssueKeys]] },
    { title: 'When did it fail?', present: p.failedAtUtc !== null, facts: [['Failed (UTC)', time(p.failedAtUtc)], ['Detected (UTC)', time(p.detectedAtUtc)]] },
    { title: 'What evidence was collected?', present: Boolean(evidence.logExcerpts.length || evidence.referencedFiles.length || snapshot),
      code: evidence.logExcerpts, groups: [['Referenced files', evidence.referencedFiles]], ...(snapshot ? { facts: [
        ['Before: gate', snapshot.qualityGate], ['Before: bugs', snapshot.bugs], ['Before: vulnerabilities', snapshot.vulnerabilities],
        ['Before: code smells', snapshot.codeSmells], ['Before: coverage (%)', snapshot.coverage], ['Before: duplicated lines (%)', snapshot.duplicatedLinesDensity],
      ] } : {}) },
    { title: 'What was the likely root cause?', present: root.confidence !== null || root.score !== null || root.citations.length > 0,
      kind: 'AI Assessment', summary: root.summary, facts: [['Confidence', root.confidence], ['Confidence score', root.score]],
      groups: [['Citations', root.citations.map(({ file, line, excerpt }) => `${file}${line === undefined ? '' : `:${String(line)}`} — ${excerpt}`)]] },
    { title: 'Why was this repair selected?', present: Boolean(p.repairSelectionRationale) && p.repairSelectionRationale !== 'No eligible repair was recorded.',
      kind: 'AI Assessment', summary: p.repairSelectionRationale },
    { title: 'Which files changed?', present: p.changedFiles.length > 0, groups: [['Changed files', p.changedFiles.map(({ path, insertions, deletions }) =>
      `${path} (+${String(insertions)} / −${String(deletions)})`)]] },
    { title: 'What did Tirion produce?', present: Boolean(tirion.sessionId || tirion.unifiedDiff || tirion.afterCommitSha), summary: tirion.summary, facts: [
      ['Session ID', tirion.sessionId], ['Branch', tirion.branchName], ['Before commit', tirion.beforeCommitSha], ['After commit', tirion.afterCommitSha],
      ['Unified diff', tirion.unifiedDiff ? 'Recorded — see Code Changes' : unknown],
    ] },
    { title: 'What were the tests before?', present: [before.passed, before.failed, before.skipped, before.failedNames].some((value) => value !== null),
      facts: [['Passed', before.passed], ['Failed', before.failed], ['Skipped', before.skipped]],
      groups: [['Failing tests', before.failedNames ?? [unknown]]] },
    { title: 'What were the tests after?', present: after.checks.length > 0 || [after.passed, after.failed, after.skipped, after.newlyPassingNames,
      after.buildPassed, after.typecheckPassed, after.lintPassed].some((value) => value !== null),
      facts: [['Passed', after.passed], ['Failed', after.failed], ['Skipped', after.skipped], ['Build', checksDisplay(after.buildPassed)],
        ['Typecheck', checksDisplay(after.typecheckPassed)], ['Lint', checksDisplay(after.lintPassed)]], groups: [
        ['Newly passing tests', after.newlyPassingNames ?? [unknown]], ['Verification checks', after.checks.map(({ name, exitCode, timedOut }) =>
          `${name}: ${timedOut ? 'Timed out' : `exit ${String(exitCode)}`}`)],
      ] },
    { title: 'What did SonarQube report?', present: sonar.status !== null, summary: sonar.notes, link: sonar.gateUrl,
      facts: [['Gate status', sonar.status], ['Analysis ID', sonar.analysisId], ['CE task ID', sonar.ceTaskId],
        ['New issues', sonar.newIssuesCount], ['Resolved issues', sonar.resolvedIssuesCount]],
      groups: [['Gate conditions', (sonar.conditions ?? []).map(({ metricKey, status, actualValue, errorThreshold }) =>
        `${metricKey}: ${status} (actual ${actualValue ?? unknown}; threshold ${errorThreshold ?? unknown})`)]] },
    { title: 'Was there an interruption?', present: true, facts: [
      ['Interrupted', interruption.wasInterrupted ? 'Yes' : 'No interruption recorded'], ['Recovery count', interruption.recoveryCount],
    ], groups: [['Recovery events', interruption.events.map(({ detectedAtUtc, interruptedStage, resumedFromCheckpointId, duplicatesPrevented, recoveryDurationMs }) =>
      `${time(detectedAtUtc)} — ${interruptedStage}; checkpoint ${resumedFromCheckpointId ?? unknown}; ${duration(recoveryDurationMs)}${
        duplicatesPrevented.length ? `; prevented: ${duplicatesPrevented.join(', ')}` : ''}`)]] },
    { title: 'What should the developer do next?', present: action.checklist.length > 0 || humanDecision,
      kind: humanDecision ? 'Human Decision' : 'AI Assessment', facts: [['Human approval', action.humanApprovalStatus],
        ['Pull request', action.prNumber], ['Pull request state', action.prState]], groups: [['Review checklist', action.checklist]], link: action.prUrl },
  ];
}

function provenance(detail: Detail, demo: boolean): Provenance {
  if (!detail.present) return 'Missing Evidence';
  if (detail.kind === 'Human Decision') return detail.kind;
  return demo ? 'Simulated (DEMO)' : detail.kind ?? 'Verified Fact';
}

const escapeMarkdown = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  .replace(/[\\`*_{}[\]#|!~]/g, '\\$&');

function passportMarkdown(passport: EvidencePassport, details: readonly Detail[], statuses: readonly Provenance[]) {
  const safe = escapeMarkdown;
  const text = details.map(({ title, summary, facts, groups, code, link }, index) => [
    `## ${String(index + 1)}. ${title}`, `**${statuses[index] ?? unknown}**`, summary ? safe(summary) : '',
    ...(facts ?? []).map(([label, value]) => `- ${label}: ${safe(String(value ?? unknown))}`),
    ...(groups ?? []).flatMap(([label, items]) => items.length ? [`**${label}**`, ...items.map((item) => `- ${safe(item)}`)] : []),
    ...(code ?? []).map((excerpt) => excerpt.split('\n').map((line) => `    ${line}`).join('\n')),
    ...(link ? [`Recorded URL: ${safe(link)}`] : []),
  ].filter(Boolean).join('\n\n')).join('\n\n');
  const diff = passport.tirionOutput.unifiedDiff;
  return `# Evidence Passport — ${safe(passport.incidentId)}\n\n${safe(passport.repository)} · ${passport.mode} · ${passport.outcomeStage}\n\n${text}${
    diff ? `\n\n## Recorded unified diff\n\n${diff.split('\n').map((line) => `    ${line}`).join('\n')}` : ''}\n`;
}

function download(filename: string, content: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = globalThis.document.createElement('a');
  link.href = url;
  link.download = filename;
  globalThis.document.body.append(link);
  try { link.click(); }
  finally { link.remove(); globalThis.setTimeout(() => { URL.revokeObjectURL(url); }, 1000); }
}

export function Passport({ passport, humanDecision }: Readonly<{ passport: EvidencePassport | null; humanDecision: boolean }>) {
  const id = useId();
  const [raw, setRaw] = useState(false);
  const [message, setMessage] = useState('');
  if (!passport) return <p>No Evidence Passport has been recorded for this incident.</p>;
  const details = questions(passport, humanDecision);
  const simulated = passport.mode === 'DEMO';
  const statuses = details.map((detail) => provenance(detail, simulated));
  const verified = statuses.filter((status) => status === 'Verified Fact').length;
  const json = JSON.stringify(passport, null, 2);
  const markdown = () => passportMarkdown(passport, details, statuses);
  const filename = `evidence-passport-${passport.incidentId.replace(/[^\w.-]/g, '-')}`;
  async function copy() {
    try { await globalThis.navigator.clipboard.writeText(markdown()); setMessage('Evidence copied to the clipboard.'); }
    catch { setMessage('Could not copy evidence. Use Download Markdown or View Raw JSON instead.'); }
  }
  function save(format: 'json' | 'md') {
    try {
      download(`${filename}.${format}`, format === 'json' ? json : markdown(), format === 'json' ? 'application/json' : 'text/markdown');
      setMessage('Evidence download requested.');
    } catch { setMessage('Could not download evidence. Use Copy Evidence or View Raw JSON instead.'); }
  }
  return <section className="incident-passport">
    <div className="split"><h3>Evidence Passport · {passport.incidentId}</h3>
      <strong className="passport-verified">{verified}/12 Verified Facts{simulated && <> · <span className="demo">DEMO Simulated</span></>}</strong></div>
    <p className="muted">Verified counts recorded facts, not AI assessments, human decisions, missing evidence, or simulated evidence.</p>
    <div className="row passport-actions">
      <button type="button" className="button" onClick={() => { void copy(); }}>Copy Evidence</button>
      <button type="button" className="button" onClick={() => { save('json'); }}>Download JSON</button>
      <button type="button" className="button" onClick={() => { save('md'); }}>Download Markdown</button>
      <button type="button" className="button" onClick={() => { globalThis.print(); }}>Print Passport</button>
      <button type="button" className="button" aria-expanded={raw} aria-controls={id} onClick={() => { setRaw(!raw); }}>{raw ? 'Hide' : 'View'} Raw JSON</button>
    </div>
    <p className="passport-status" role="status">{message}</p>
    <div id={id} hidden={!raw}>{raw && <pre className="evidence passport-raw" aria-label="Raw Evidence Passport JSON">{json}</pre>}</div>
    <ol className="passport-grid">{details.map(({ title, summary, facts, groups, link, code }, index) => <li className="question passport-question" key={title}>
      <div className="split"><h4>{index + 1}. {title}</h4><span className="badge passport-provenance" data-provenance={statuses[index]}>{statuses[index]}</span></div>
      {summary && <p>{summary}</p>}
      {facts && <dl className="facts">{facts.map(([label, value]) => <PassportFact key={label} label={label} value={value} />)}</dl>}
      {groups?.map(([label, items]) => items.length > 0 && <div className="passport-detail-list" key={label}><h5>{label}</h5>
        <ul>{items.map((item, itemIndex) => <li key={`${item}:${String(itemIndex)}`}>{item}</li>)}</ul></div>)}
      {code?.map((excerpt, excerptIndex) => <pre className="evidence" aria-label={`Recorded evidence excerpt ${String(excerptIndex + 1)}`}
        key={excerptIndex}>{excerpt}</pre>)}
      <SafeLink url={link}>{index === 9 ? 'Open SonarQube quality gate' : 'Open pull request'}</SafeLink>
    </li>)}</ol>
  </section>;
}

function PassportFact({ label, value }: Readonly<{ label: string; value: Fact[1] }>) {
  return <><dt>{label}</dt><dd>{value ?? unknown}</dd></>;
}
