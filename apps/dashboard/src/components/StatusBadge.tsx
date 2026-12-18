import { Activity, CheckCircle2, Circle, CircleAlert, CirclePause, CircleStop } from 'lucide-react';

const positive = new Set(['RUNNING', 'ACTIVE', 'COMPLETED', 'OK', 'APPROVED', 'SUCCEEDED', 'VERIFIED_PR_READY', 'PR_READY']);
const negative = new Set(['ERROR', 'FAILED', 'BLOCKED', 'INTERRUPTED', 'ESCALATED', 'CRITICAL']);
const caution = new Set(['WARN', 'DEMO', 'PAUSED', 'PENDING', 'CHANGES_REQUESTED', 'HIGH', 'RETRYING', 'DEGRADED', 'MISSING_TOKEN']);
const signal = new Set(['WAITING', 'WATCHING', 'SCANNING', 'REPLAY', 'LOCAL', 'CONFIGURED', 'SCANNED']);
const ai = new Set(['INVESTIGATING', 'REPAIRING', 'VERIFYING']);
export function StatusBadge({ status }: Readonly<{ status: string }>) {
  const key = status.toUpperCase();
  const tone = positive.has(key) ? 'good' : negative.has(key) ? 'bad' : caution.has(key) ? 'warn'
    : ai.has(key) ? 'ai' : signal.has(key) ? 'signal' : 'neutral';
  const Icon = key === 'PAUSED' ? CirclePause : key === 'STOPPED' ? CircleStop : key === 'RUNNING' || key === 'ACTIVE' || ai.has(key) ? Activity
    : tone === 'good' ? CheckCircle2 : tone === 'bad' || tone === 'warn' ? CircleAlert : Circle;
  return <span className={`badge ${tone}`}><Icon size={14} aria-hidden="true" />{key.replaceAll('_', ' ')}</span>;
}
