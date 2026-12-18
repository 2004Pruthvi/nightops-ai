import type { ReactNode } from 'react';
import { isSafeHttpsUrl } from '../api/client.js';

export const unknown = 'Not recorded';
export function duration(ms: number | null | undefined): string {
  if (ms == null) return unknown;
  if (ms < 1000) return `${String(ms)} ms`;
  const seconds = Math.floor(ms / 1000);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${pad(Math.floor(seconds / 3600))}:${pad(Math.floor(seconds / 60) % 60)}:${pad(seconds % 60)}`;
}
export const time = (value: string | null | undefined) => value == null ? unknown : new Date(value).toLocaleString(undefined, { timeZone: 'UTC', timeZoneName: 'short' });

export function Heading({ title, label, children }: Readonly<{ title: string; label: string; children?: ReactNode }>) {
  return <header className="page-heading"><p className="eyebrow">{label}</p><h1>{title}</h1>{children && <p className="muted">{children}</p>}</header>;
}
export function Panel({ title, children }: Readonly<{ title: string; children: ReactNode }>) {
  return <section className="panel"><h2>{title}</h2>{children}</section>;
}
export function Metrics({ values, className }: Readonly<{ values: readonly (readonly [string, ReactNode])[]; className?: string }>) {
  return <dl className={className ? `metrics ${className}` : 'metrics'}>{values.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>;
}
export function SafeLink({ url, children }: Readonly<{ url: string | null | undefined; children: ReactNode }>) {
  return isSafeHttpsUrl(url) ? <a href={url} target="_blank" rel="noopener noreferrer">{children}</a> : null;
}
export function LoadState({ error, loading }: Readonly<{ error: string | undefined; loading: boolean }>) {
  if (error) return <p className="notice error" role="alert">{error}</p>;
  return loading ? <p className="notice" role="status">Loading persisted evidence…</p> : null;
}
export function Table({ title, headings, children }: Readonly<{ title: string; headings: string[]; children: ReactNode }>) {
  return <div className="table-scroll" role="region" aria-label={title}><table><caption>{title}</caption>
    <thead><tr>{headings.map((label) => <th key={label} scope="col">{label}</th>)}</tr></thead><tbody>{children}</tbody>
  </table></div>;
}
