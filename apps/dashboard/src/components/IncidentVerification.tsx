import type { IncidentDetails } from '../api/types.js';
import { StatusBadge } from './StatusBadge.js';
import { SafeLink, Table, unknown } from './ui.js';

type IncidentProps = Readonly<{ incident: IncidentDetails }>;

export function currentVerdict(incident: IncidentDetails) {
  const verdict = incident.verificationVerdict;
  return verdict?.attempt === incident.attempt ? verdict : undefined;
}

export function currentSonarStatus(incident: IncidentDetails) {
  return currentVerdict(incident)?.sonarReport?.status ?? incident.passport?.sonarReport.status ?? null;
}

export function IncidentVerification({ incident }: IncidentProps) {
  const verdict = currentVerdict(incident);
  const before = verdict?.testsBefore ?? incident.passport?.testsBefore;
  const after = verdict?.testsAfter ?? incident.passport?.testsAfter;
  const checks = verdict?.checks ?? incident.passport?.testsAfter.checks ?? [];
  const comparisons = [['Passed', before?.passed, after?.passed], ['Failed', before?.failed, after?.failed],
    ['Skipped', before?.skipped, after?.skipped]] as const;
  const failedNames = incident.passport?.testsBefore.failedNames;
  const passingNames = incident.passport?.testsAfter.newlyPassingNames;
  return <section className="incident-stack">
    <h3>Verification evidence</h3>
    {verdict && <div className="row"><StatusBadge status={verdict.verdict} /><span>Attempt {verdict.attempt}</span></div>}
    <Table title="Recorded test counts before and after" headings={['Result', 'Before', 'After']}>
      {comparisons.map(([name, prior, next]) => <tr key={name}><th scope="row">{name}</th><td>{prior ?? unknown}</td><td>{next ?? unknown}</td></tr>)}
    </Table>
    {failedNames && failedNames.length > 0 && <p>Failing tests before: {failedNames.join(', ')}</p>}
    {passingNames && passingNames.length > 0 && <p>Newly passing tests: {passingNames.join(', ')}</p>}
    {checks.length ? <Table title="Recorded verification checks" headings={['Check', 'Status', 'Exit code']}>
      {checks.map(({ name, timedOut, exitCode }, index) => <tr key={`${name}:${String(index)}`}><th scope="row">{name}</th>
        <td><StatusBadge status={timedOut ? 'TIMED OUT' : exitCode === 0 ? 'OK' : 'FAILED'} /></td><td>{exitCode}</td></tr>)}
    </Table> : <p>No command results were recorded for this attempt.</p>}
    {incident.passport && <dl className="facts">{([
      ['Build', incident.passport.testsAfter.buildPassed], ['Typecheck', incident.passport.testsAfter.typecheckPassed], ['Lint', incident.passport.testsAfter.lintPassed],
    ] as const).map(([label, result]) => <div className="incident-fact" key={label}><dt>{label}</dt>
      <dd>{result === null ? unknown : <StatusBadge status={result ? 'OK' : 'FAILED'} />}</dd></div>)}</dl>}
    {verdict?.feedback && <><h4>Recorded verification feedback · {verdict.feedback.kind}</h4><ul className="plain-list">
      {verdict.feedback.messages.map((message, index) => <li key={index}>{message}</li>)}
    </ul></>}
  </section>;
}

const metrics = [
  ['Bugs', 'bugs', 'new_bugs'], ['Code smells', 'code_smells', 'new_code_smells'], ['Coverage (%)', 'coverage', 'new_coverage'],
  ['Duplicated lines (%)', 'duplicated_lines_density', 'new_duplicated_lines_density'],
] as const;

export function IncidentSonar({ incident }: IncidentProps) {
  const actual = currentVerdict(incident)?.sonarReport;
  const recorded = incident.passport?.sonarReport;
  const status = currentSonarStatus(incident);
  const conditions = actual?.conditions ?? recorded?.conditions ?? [];
  const commitAnalysis = actual?.analysisId ?? recorded?.analysisId;
  const ceTask = actual?.ceTaskId ?? recorded?.ceTaskId;
  const notes = actual?.notes ?? recorded?.notes;
  const gateUrl = actual?.gateUrl ?? recorded?.gateUrl;
  const actualFor = (key: string) => conditions.find(({ metricKey }) => metricKey === key)?.actualValue ?? unknown;
  return <section className="incident-stack">
    <div className="row"><h3>SonarQube quality gate</h3>{status ? <StatusBadge status={status} /> : <span>{unknown}</span>}</div>
    {status !== 'OK' && <p className="notice warn">No passing quality gate was recorded for this proposal. Missing, pending, or non-passing results do not verify a repair.</p>}
    {notes && <p>{notes}</p>}
    <dl className="facts"><dt>Analysis ID</dt><dd><code>{commitAnalysis ?? unknown}</code></dd>
      <dt>CE task ID</dt><dd><code>{ceTask ?? unknown}</code></dd></dl>
    <SafeLink url={gateUrl}>Open SonarQube quality gate</SafeLink>
    <Table title="Recorded SonarQube verdict metrics" headings={['Metric', 'Overall code', 'New code']}>
      {metrics.map(([label, all, recent]) => <tr key={all}><th scope="row">{label}</th><td>{actualFor(all)}</td><td>{actualFor(recent)}</td></tr>)}
    </Table>
    {conditions.length ? <Table title="Quality gate conditions" headings={['Metric key', 'Status', 'Actual value', 'Error threshold']}>
      {conditions.map(({ metricKey, status: condition, actualValue, errorThreshold }, index) => <tr key={`${metricKey}:${String(index)}`}>
        <th scope="row"><code>{metricKey}</code></th><td><StatusBadge status={condition} /></td><td>{actualValue ?? unknown}</td><td>{errorThreshold ?? unknown}</td>
      </tr>)}
    </Table> : <p>No quality gate conditions were recorded.</p>}
  </section>;
}
