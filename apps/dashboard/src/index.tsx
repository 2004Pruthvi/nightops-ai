import { Activity, MoonStar } from 'lucide-react';
import { CartesianGrid, LineChart, ResponsiveContainer, XAxis, YAxis } from 'recharts';

const panels = [
  { label: 'Shift', value: 'Not connected' },
  { label: 'Incidents', value: 'No data' },
  { label: 'Quality Gate', value: 'Not verified' },
];

export function Dashboard() {
  return (
    <div className="min-h-screen bg-canvas font-sans text-slate-100">
      <header className="border-b border-line bg-panel">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-6 py-5">
          <div className="flex items-center gap-3 font-semibold"><MoonStar className="size-5 text-nominal" aria-hidden="true" /> NightOps AI</div>
          <p className="rounded-md border border-line bg-raised px-3 py-1 font-mono text-xs text-caution">Phase 2 scaffold</p>
        </div>
      </header>
      <main className="mx-auto max-w-6xl space-y-8 px-6 py-10">
        <div>
          <p className="mb-2 font-mono text-xs uppercase tracking-widest text-signal">Operations overview</p>
          <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">SRE Command Center</h1>
          <p className="mt-3 text-slate-300">This shell does not display live shift or incident data.</p>
        </div>
        <dl className="grid gap-3 sm:grid-cols-3">
          {panels.map(({ label, value }) => (
            <div key={label} className="rounded-lg border border-line bg-panel p-5">
              <dt className="font-mono text-xs uppercase text-slate-300">{label}</dt>
              <dd className="mt-2 text-lg font-semibold">{value}</dd>
            </div>
          ))}
        </dl>
        <section className="rounded-lg border border-line bg-panel p-5" aria-labelledby="activity-heading">
          <h2 id="activity-heading" className="flex items-center gap-2 font-semibold"><Activity className="size-4 text-signal" aria-hidden="true" /> Deployment activity</h2>
          <div className="relative mt-5 h-48 overflow-hidden rounded-md bg-canvas">
            <div className="h-full" aria-hidden="true">
              <ResponsiveContainer width="100%" height="100%" minWidth={0}>
                <LineChart data={[]} accessibilityLayer={false}>
                  <CartesianGrid stroke="var(--color-line)" vertical={false} />
                  <XAxis tick={false} axisLine={false} tickLine={false} />
                  <YAxis tick={false} axisLine={false} tickLine={false} />
                </LineChart>
              </ResponsiveContainer>
            </div>
            <p className="absolute inset-0 grid place-items-center text-sm text-slate-300">No deployment telemetry connected</p>
          </div>
        </section>
      </main>
    </div>
  );
}
