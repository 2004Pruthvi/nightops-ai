import { Play, Pause, RotateCcw } from 'lucide-react';
import { demoScenarios } from '../api/guards.js';
import { playbackSpeeds } from '../api/replay-engine.js';
import type { DemoScenario } from '../api/types.js';
import type { DashboardSession } from '../api/use-dashboard.js';
import { time } from './ui.js';

const scenarioLabels: Readonly<Record<DemoScenario, string>> = {
  'full-suite': 'Full Suite', 'end-to-end-repair': 'End-to-End Repair', 'ts-compile': 'TS Compile Fail', 'unit-test': 'Unit Test Fail',
  'sonar-smell': 'Sonar Smell', 'retry-success': 'Retry Success', 'low-confidence-escalation': 'Escalation',
  'crash-recovery': 'Crash Recovery', 'verification-blocked': 'Gate Blocked',
};

function ReplayStrip({ session }: Readonly<{ session: DashboardSession }>) {
  const { runs, runId, replay, noRuns, selectRun } = session;
  const { playing, length, cursor, clock, speed, seek, jumps } = replay;
  return <section className="mode-strip replay-strip" aria-label="Replay transport">
    <div className="row"><strong className="mode-label">REPLAY SHIFT · READ-ONLY</strong>
      <label>Recorded run <select value={runId} disabled={!runs.length} onChange={(event) => { selectRun(event.target.value); }}>
        {!runs.length && <option value="">No runs available</option>}
        {runs.map((run) => <option key={run.runId} value={run.runId}>{time(run.startedAtUtc)} · {run.mode} · {run.runId}</option>)}
      </select></label>
      <span className="mono replay-clock">Original UTC clock: <time dateTime={clock}>{clock ?? 'Not recorded'}</time></span></div>
    {noRuns ? <p className="muted">No recorded runs are available. Select Demo Sandbox to explore simulated evidence.</p> : <>
      <div className="row"><button type="button" className="button" disabled={!length} onClick={playing ? replay.pause : replay.play}>
        {playing ? <Pause size={15} aria-hidden="true" /> : <Play size={15} aria-hidden="true" />}{playing ? 'Pause' : 'Play'}</button>
        <button type="button" className="button" disabled={!length} onClick={replay.restart}><RotateCcw size={15} aria-hidden="true" /> Restart</button>
        <div className="row compact" role="group" aria-label="Playback speed">{playbackSpeeds.map((value) => <button className="button" type="button" key={value}
          aria-pressed={speed === value} disabled={!length} onClick={() => { replay.setSpeed(value); }}>{value}x</button>)}</div>
        <label className="scrubber">Timeline scrubber <input type="range" min={0} max={length} value={cursor} disabled={!length}
          onChange={(event) => { seek(event.currentTarget.valueAsNumber); }} /> <span className="mono">{cursor}/{length}</span></label>
      </div>
      <div className="row compact" role="group" aria-label="Jump to recorded milestone">{jumps.map(({ label, enabled, jump }) =>
        <button className="button" type="button" key={label} disabled={!enabled} onClick={jump}>Jump to {label}</button>)}</div>
    </>}
  </section>;
}

export function ModeStrip({ session, onMode }: Readonly<{ session: DashboardSession; onMode: DashboardSession['switchMode'] }>) {
  if (session.mode === 'REPLAY') return <ReplayStrip session={session} />;
  const { overview } = session.data;
  if (session.mode === 'DEMO') return <section className="mode-strip simulator-strip row" aria-label="Demo Sandbox settings">
    <strong className="mode-label">DEMO MODE · SIMULATED SANDBOX</strong>
    <label>Scenario <select value={session.demo?.scenario ?? 'full-suite'} disabled={session.busy || !session.demo}
      onChange={(event) => {
        const scenario = demoScenarios.find((entry) => entry === event.target.value);
        if (scenario) void session.chooseScenario(scenario);
      }}>{(session.demo?.scenarios ?? demoScenarios).map((scenario) => <option key={scenario} value={scenario}>{scenarioLabels[scenario]}</option>)}</select></label>
    <button className="button" type="button" disabled={session.busy || !session.demo} onClick={() => { void session.resetDemo(); }}>Reset</button>
    <span className="muted">Isolated fixtures. No external actions.</span>
  </section>;
  if (overview?.shift) return <section className={`mode-strip ${overview.shift.mode === 'DEMO' ? 'simulator-strip' : ''}`} aria-label="Shift monitoring">
    {overview.shift.mode === 'DEMO' && <strong className="mode-label">DEMO MODE · SIMULATED SANDBOX</strong>}
    <span>{overview.shift.healthySummary}</span></section>;
  if (!overview) return null;
  return <section className="mode-strip row" aria-label="Shift monitoring"><strong>No shift data recorded yet</strong>
    <span className="muted">Start a worker shift or explore labeled evidence.</span>
    <button type="button" className="button" onClick={() => { onMode('DEMO'); }}>Open Demo Sandbox</button>
    <button type="button" className="button" onClick={() => { onMode('REPLAY'); }}>Open Replay Shift</button>
  </section>;
}
