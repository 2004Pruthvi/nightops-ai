import { useEffect, useMemo, useState } from 'react';
import { chronological, isReportEvent, orderedEvents } from './events.js';
import { projectReplay } from './replay-projection.js';
import type { ReplayRun, ReplayRunBundle } from './types.js';

export const playbackSpeeds = [1, 2, 5, 10, 50] as const;
export type PlaybackSpeed = typeof playbackSpeeds[number];
interface Position { bundle: ReplayRunBundle | undefined; cursor: number; playing: boolean }

export function useReplayEngine(run: ReplayRun | undefined, bundle: ReplayRunBundle | undefined) {
  const timeline = useMemo(() => orderedEvents(bundle?.events.filter((event) => event.runId === run?.runId) ?? []), [bundle, run?.runId]);
  const [position, setPosition] = useState<Position>({ bundle, cursor: 0, playing: false });
  const [speed, setSpeed] = useState<PlaybackSpeed>(1);
  const cursor = position.bundle === bundle ? position.cursor : 0;
  const playing = position.bundle === bundle && position.playing && cursor < timeline.length;
  const clock = timeline[cursor - 1]?.timestamp ?? run?.startedAtUtc;
  useEffect(() => {
    const next = timeline[cursor];
    if (!playing || !next || !clock) return;
    const timeout = Math.min(2_147_483_647, Math.max(16, chronological(next.timestamp, clock) / speed));
    const timer = globalThis.setTimeout(() => { setPosition({ bundle, cursor: cursor + 1, playing: cursor + 1 < timeline.length }); }, timeout);
    return () => { globalThis.clearTimeout(timer); };
  }, [bundle, clock, cursor, playing, speed, timeline]);
  const data = useMemo(() => run && bundle ? projectReplay(run, bundle, timeline, cursor) : undefined, [run, bundle, cursor, timeline]);
  const seek = (value: number) => {
    setPosition({ bundle, cursor: Math.max(0, Math.min(timeline.length, Math.trunc(value))), playing: false });
  };
  const jump = (matches: (event: (typeof timeline)[number]) => boolean) => {
    const next = timeline.findIndex((event, index) => index >= cursor && matches(event));
    const first = next === -1 ? timeline.findIndex(matches) : next;
    if (first !== -1) seek(first + 1);
  };
  const targets = {
    Incident: (event: (typeof timeline)[number]) => event.kind === 'incident.detected' || (event.incidentId !== undefined &&
      timeline.find((candidate) => candidate.incidentId === event.incidentId) === event),
    Repair: (event: (typeof timeline)[number]) => (event.details?.to ?? event.stage) === 'REPAIR_STARTED',
    Recovery: (event: (typeof timeline)[number]) => event.kind === 'recovery.resumed',
    Report: (event: (typeof timeline)[number]) => isReportEvent(event) || bundle?.report != null && event === timeline.at(-1),
  };
  const jumps = Object.entries(targets).map(([label, matches]) => ({ label, enabled: timeline.some(matches), jump: () => { jump(matches); } }));
  return { data, cursor, length: timeline.length, clock, playing, speed, setSpeed, seek, jumps,
    play: () => { setPosition({ bundle, cursor: cursor >= timeline.length ? 0 : cursor, playing: timeline.length > 0 }); },
    pause: () => { seek(cursor); }, restart: () => { seek(0); },
    jumpToIncident: () => { jump(targets.Incident); }, jumpToRepair: () => { jump(targets.Repair); },
    jumpToRecovery: () => { jump(targets.Recovery); }, jumpToReport: () => { jump(targets.Report); } };
}

export type ReplayEngine = ReturnType<typeof useReplayEngine>;