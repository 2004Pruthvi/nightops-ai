import { Activity, CheckCircle2, Circle, CircleAlert, CirclePause, CircleStop } from 'lucide-react';

const positive = new Set(['RUNNING', 'ACTIVE', 'COMPLETED', 'OK', 'APPROVED', 'SUCCEEDED', 'VERIFIED_PR_READY', 'PR_READY']);
const negative = new Set(['ERROR', 'FAILED', 'BLOCKED', 'INTERRUPTED', 'ESCALATED', 'CRITICAL']);
const caution = new Set(['WARN', 'DEMO', 'PAUSED', 'PENDING', 'CHANGES_REQUESTED', 'HIGH']);
export function StatusBadge({ status }: Readonly<{ status: string }>) {
  const key = status.toUpperCase();
  const tone = positive.has(key) ? 'good' : negative.has(key) ? 'bad' : caution.has(key) ? 'warn' : 'neutral';
  const Icon = key === 'PAUSED' ? CirclePause : key === 'STOPPED' ? CircleStop : key === 'RUNNING' || key === 'ACTIVE' ? Activity
    : tone === 'good' ? CheckCircle2 : tone === 'bad' || tone === 'warn' ? CircleAlert : Circle;
  return <span className={`badge ${tone}`}><Icon size={14} aria-hidden="true" />{key.replaceAll('_', ' ')}</span>;
}
