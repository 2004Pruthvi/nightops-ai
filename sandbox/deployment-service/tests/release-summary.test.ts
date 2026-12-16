import { expect, it } from 'vitest';
import { summarizeReleases } from '../src/release-summary.js';
import { event } from './events.js';

it('orders UTC days and normalizes explicit offsets before grouping', () => {
  const releases = [event({ deployedAt: '2026-12-21T01:00:00Z' }),
    event({ deployedAt: '2026-12-21T00:30:00+02:00', service: 'edge' }),
    event({ deployedAt: '2026-12-20T23:59:00Z', outcome: 'failed' })];
  const summary = summarizeReleases(releases);
  expect(summary.map((day) => day.day)).toEqual(['2026-12-20', '2026-12-21']);
  expect(summary[0]).toMatchObject({ timeZone: 'UTC', services: ['edge', 'release-api'], metrics: { total: 2, successRate: 0.5 } });
});

it('buckets around local midnight even when deployments share a UTC day', () => {
  const releases = [event({ deployedAt: '2026-12-21T07:59:59Z' }), event({ deployedAt: '2026-12-21T08:00:00Z' })];
  expect(summarizeReleases(releases, 'America/Los_Angeles').map((day) => day.day)).toEqual(['2026-12-20', '2026-12-21']);
});

it('honors the zone offset on daylight saving transition days', () => {
  const releases = [event({ deployedAt: '2026-03-08T04:59:59Z' }), event({ deployedAt: '2026-03-08T05:00:00Z' }),
    event({ deployedAt: '2026-03-09T03:59:59Z' }), event({ deployedAt: '2026-03-09T04:00:00Z' })];
  expect(summarizeReleases(releases, 'America/New_York').map(({ day, metrics }) => [day, metrics.total]))
    .toEqual([['2026-03-07', 1], ['2026-03-08', 2], ['2026-03-09', 1]]);
});

it.each(['2026-12-20T12:00:00', '2026-02-30T12:00:00Z', 'nonsense'])('rejects invalid or offset-free timestamps: %s', (deployedAt) => {
  expect(() => summarizeReleases([event({ deployedAt })])).toThrow(RangeError);
});

it('rejects invalid zones and returns no fabricated data for empty input', () => {
  expect(() => summarizeReleases([], 'Invalid/Zone')).toThrow(RangeError);
  expect(summarizeReleases([])).toEqual([]);
});
