import { useEffect, useRef, useState } from 'react';
import type { IncidentDetails } from '../api/types.js';
import { IncidentInvestigation, type IncidentMode, type ReviewIncident } from '../components/IncidentInvestigation.js';
import { StatusBadge } from '../components/StatusBadge.js';
import { Heading, LoadState, Panel, Table, time } from '../components/ui.js';

const severities = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'] as const;
const outcomes = ['PR_READY', 'ESCALATED', 'BLOCKED', 'FAILED', 'IN PROGRESS'] as const;
const pageSizes = [10, 25, 50];
const outcomeOf = (item: IncidentDetails) => item.outcome ?? 'IN PROGRESS';
const agentsOf = (item: IncidentDetails) => new Set([
  ...item.agentRuns.map(({ agent }) => agent), ...item.events.flatMap(({ agent }) => agent ? [agent] : []),
  ...(item.passport?.agentHandoffTimeline.map(({ agent }) => agent) ?? []),
]);
const distinctValues = (values: readonly string[]) => [...new Set(values)].sort((a, b) => a.localeCompare(b));
const humanize = (label: string) => label.replaceAll('_', ' ');

const sorts: ReadonlyArray<readonly [string, string, (a: IncidentDetails, b: IncidentDetails) => number]> = [
  ['newest', 'Newest first', (a, b) => Date.parse(b.detectedAtUtc) - Date.parse(a.detectedAtUtc)],
  ['oldest', 'Oldest first', (a, b) => Date.parse(a.detectedAtUtc) - Date.parse(b.detectedAtUtc)],
  ['highest', 'Severity: highest first', (a, b) => severities.indexOf(a.severity) - severities.indexOf(b.severity)],
  ['lowest', 'Severity: lowest first', (a, b) => severities.indexOf(b.severity) - severities.indexOf(a.severity)],
  ['repository', 'Repository: A–Z', (a, b) => a.repository.localeCompare(b.repository)],
  ['stage', 'Current stage: A–Z', (a, b) => a.currentStage.localeCompare(b.currentStage)],
  ['outcome', 'Outcome: A–Z', (a, b) => outcomeOf(a).localeCompare(outcomeOf(b))],
  ['attempts', 'Most attempts first', (a, b) => b.attempt - a.attempt],
];
const initialFilters = { search: '', repository: '', severity: '', agent: '', stage: '', outcome: '', from: '', to: '', sort: 'newest' };
type Filters = typeof initialFilters;

function SelectFilter({ field, label, all, value, options, update }: Readonly<{
  field: string; label: string; all?: string; value: string; options: readonly (readonly [string, string])[]; update: (value: string) => void;
}>) {
  const id = `incident-${field}`;
  return <label className="incident-filter" htmlFor={id}>{label}<select id={id} value={value} onChange={(event) => { update(event.target.value); }}>
    {all !== undefined && <option value="">{all}</option>}
    {options.map(([key, name]) => <option value={key} key={key}>{name}</option>)}
  </select></label>;
}

const optionsFrom = (values: readonly string[]) => values.map((value) => [value, humanize(value)] as const);

interface Props {
  incidents: IncidentDetails[] | undefined;
  selectedId: string | undefined;
  initialTab?: string | undefined;
  mode: IncidentMode;
  navigate: (path: string) => void;
  review: ReviewIncident;
}

export function IncidentExplorerPage({ incidents, selectedId, initialTab, mode, navigate, review }: Readonly<Props>) {
  const [filters, setFilters] = useState(initialFilters);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(pageSizes[0] ?? 10);
  const investigation = useRef<HTMLDivElement>(null);
  const focusRequest = useRef<string | undefined>(undefined);
  function focusInvestigation() {
    investigation.current?.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')?.focus();
  }
  const setFilter = (field: keyof Filters) => (value: string) => {
    setFilters((current) => ({ ...current, [field]: value })); setPage(1);
  };
  const query = filters.search.trim().toLowerCase();
  const { from, to, agent, stage, repository, severity, outcome, sort } = filters;
  const invalidRange = Boolean(from && to && from > to);
  const compare = sorts.find(([value]) => value === sort)?.[2];
  const matching = (incidents ?? []).filter((item) => {
    const day = item.detectedAtUtc.slice(0, 10);
    const searchable = [item.incidentId, item.repository, item.runId, item.commitSha, item.failureCategory, item.workflowRunId,
      item.input.target, item.input.workflowName, item.input.failedJobName, item.passport?.whatFailed.summary, ...item.sonarIssueKeys].join(' ').toLowerCase();
    return !invalidRange && (!from || day >= from) && (!to || day <= to) && (!agent || agentsOf(item).has(agent)) &&
      (!stage || item.currentStage === stage) && (!repository || item.repository === repository) && (!severity || item.severity === severity) &&
      (!outcome || outcomeOf(item) === outcome) && (!query || searchable.includes(query));
  }).sort((a, b) => (compare?.(a, b) ?? 0) || a.incidentId.localeCompare(b.incidentId));
  const pages = Math.max(1, Math.ceil(matching.length / pageSize));
  const visiblePage = Math.min(page, pages);
  const offset = (visiblePage - 1) * pageSize;
  const visible = matching.slice(offset, offset + pageSize);
  const selected = incidents?.find((item) => item.incidentId === selectedId);
  const investigationId = selected?.incidentId;
  useEffect(() => {
    if (investigationId && focusRequest.current === investigationId) {
      focusRequest.current = undefined; focusInvestigation();
    }
  }, [investigationId]);
  const repositories = distinctValues([repository, ...(incidents?.map((item) => item.repository) ?? [])].filter(Boolean));
  const agents = distinctValues([agent, ...(incidents?.flatMap((item) => [...agentsOf(item)]) ?? [])].filter(Boolean));
  const stages = distinctValues([stage, ...(incidents?.map((item) => item.currentStage) ?? [])].filter(Boolean));
  return <><Heading title="Incident Explorer" label="03 / Incident evidence">Inspect verified outcomes, checkpoint evidence, and local human review.</Heading>
    <LoadState error={undefined} loading={!incidents} />
    <Panel title="Recorded incidents">
      <div className="incident-filters" role="group" aria-label="Incident filters">
        <label className="incident-filter" htmlFor="incident-search">Search incidents<input id="incident-search" type="search"
          placeholder="ID, repository, or failure" value={filters.search} onChange={(event) => { setFilter('search')(event.target.value); }} /></label>
        <SelectFilter field="repository" label="Repository" all="All repositories" value={repository} options={repositories.map((value) => [value, value])} update={setFilter('repository')} />
        <SelectFilter field="severity" label="Severity" all="All severities" value={severity} options={optionsFrom(severities)} update={setFilter('severity')} />
        <SelectFilter field="agent" label="Agent" all="All agents" value={agent} options={optionsFrom(agents)} update={setFilter('agent')} />
        <SelectFilter field="stage" label="Stage" all="All stages" value={stage} options={optionsFrom(stages)} update={setFilter('stage')} />
        <SelectFilter field="outcome" label="Outcome" all="All outcomes" value={outcome} options={optionsFrom(outcomes)} update={setFilter('outcome')} />
        <label className="incident-filter" htmlFor="incident-date-from">From date (UTC)<input id="incident-date-from" type="date" value={from}
          aria-invalid={invalidRange || undefined} onChange={(event) => { setFilter('from')(event.target.value); }} /></label>
        <label className="incident-filter" htmlFor="incident-date-to">To date (UTC)<input id="incident-date-to" type="date" value={to}
          aria-invalid={invalidRange || undefined} onChange={(event) => { setFilter('to')(event.target.value); }} /></label>
        <SelectFilter field="sort" label="Sort by" value={sort} options={sorts.map(([value, label]) => [value, label])} update={setFilter('sort')} />
        <button className="button" type="button" onClick={() => { setFilters(initialFilters); setPage(1); }}>Reset filters</button>
      </div>
      {invalidRange && <p role="alert" className="notice error">From date must be on or before the to date.</p>}
      {incidents && (visible.length ? <Table title="Incident results"
        headings={['Incident', 'Repository', 'Severity', 'Current stage', 'Outcome', 'Attempts', 'Detected UTC', 'Evidence']}>
        {visible.map((item) => <tr key={item.incidentId} className={item.incidentId === selectedId ? 'incident-selected' : undefined}>
          <th scope="row">{item.incidentId} {item.mode === 'DEMO' && <StatusBadge status="DEMO" />}</th><td>{item.repository}</td>
          <td><StatusBadge status={item.severity} /></td><td>{humanize(item.currentStage)}</td><td><StatusBadge status={outcomeOf(item)} /></td>
          <td>{item.attempt}</td><td><time dateTime={item.detectedAtUtc}>{time(item.detectedAtUtc)}</time></td>
          <td><button type="button" className="button" aria-current={item.incidentId === selectedId ? 'true' : undefined}
            onClick={() => {
              if (item.incidentId === investigationId) { focusInvestigation(); return; }
              focusRequest.current = item.incidentId;
              navigate(`/incidents/${encodeURIComponent(item.incidentId)}`);
            }}>Inspect {item.incidentId}</button></td>
        </tr>)}
      </Table> : <p className="muted">{incidents.length ? 'No matching incidents.' : 'No incidents recorded for this view.'}</p>)}
      {incidents && <div className="incident-pagination split" aria-label="Incident pagination" role="group">
        <p role="status">{matching.length ? `${String(offset + 1)}–${String(offset + visible.length)} of ${String(matching.length)} incidents` : '0 incidents'}</p>
        <div className="row">
          <label htmlFor="incident-page-size">Rows per page</label><select id="incident-page-size" value={pageSize} onChange={(event) => {
            setPageSize(Number(event.target.value)); setPage(1);
          }}>{pageSizes.map((size) => <option key={size}>{size}</option>)}</select>
          <button type="button" className="button" disabled={visiblePage === 1} onClick={() => { setPage(visiblePage - 1); }}>Previous page</button>
          <span>Page {visiblePage} of {pages}</span>
          <button type="button" className="button" disabled={visiblePage === pages} onClick={() => { setPage(visiblePage + 1); }}>Next page</button>
        </div>
      </div>}
    </Panel>
    {selected && <Panel title={`Incident investigation · ${selected.incidentId}`}>
      <div ref={investigation}><IncidentInvestigation key={`${mode}:${selected.runId}:${selected.incidentId}:${initialTab ?? ''}`} incident={selected}
        initialTab={initialTab} mode={mode} review={review} /></div>
    </Panel>}
    {incidents && selectedId && !selected && <p className="notice" role="status">The requested incident was not recorded in this view.</p>}
  </>;
}
