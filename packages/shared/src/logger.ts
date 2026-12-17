import { z } from 'zod';
import { REDACTED, redactSecrets } from './redaction.js';

export type LogValue = null | boolean | number | string | readonly LogValue[] | LogFields;
export interface LogFields { readonly [field: string]: LogValue }
export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export function redactLogValue(value: LogValue, secrets?: (string | undefined)[]): LogValue {
  if (typeof value === 'string') return redactSecrets(value, secrets);
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return (value as readonly LogValue[]).map((item) => redactLogValue(item, secrets));
  return Object.fromEntries(Object.entries(value as LogFields).map(([key, item]) => [
    redactSecrets(key, secrets),
    /(?:token|password|secret|authorization|api[_-]?key|private[_-]?key)$/i.test(key)
      ? REDACTED : redactLogValue(item, secrets),
  ]));
}

/** Redact a serializable DTO, omitting its optional undefined fields. */
export function redactJsonRecord(value: object): LogValue {
  return redactLogValue(z.json().parse(JSON.parse(JSON.stringify(value))));
}

export function createJsonLogger(options: {
  sink?: (line: string) => void;
  now?: () => Date;
  secrets?: (string | undefined)[];
} = {}) {
  const { sink = (line: string) => { process.stdout.write(`${line}\n`); }, now = () => new Date(), secrets } = options;
  return function log(level: LogLevel, message: string, fields: LogFields = {}): void {
    sink(JSON.stringify({ timestamp: now().toISOString(), level, message: redactSecrets(message, secrets), fields: redactLogValue(fields, secrets) }));
  };
}
