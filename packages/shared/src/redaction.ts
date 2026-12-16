import { secretEnvKeys } from './config.js';

export const REDACTED = '[REDACTED]';

const credentialPatterns = [
  /-----BEGIN [\w ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [\w ]*PRIVATE KEY(?: BLOCK)?-----|$)/g,
  /\bBearer[ \t]+[\w.~+/=-]+/gi,
  /\b(?:gh[pousr]_|github_pat_|sq[upa]_)[\w-]+/g,
  /\b(?:sk-|AIza)[\w-]+/g,
  /\beyJ[\w-]*\.eyJ[\w-]*\.[\w-]+/g,
];

export function redactSecrets(text: string, secrets = secretEnvKeys.map((key) => process.env[key])): string {
  const ranges: { start: number; end: number }[] = [];
  for (const pattern of credentialPatterns) {
    for (const match of text.matchAll(pattern)) {
      ranges.push({ start: match.index, end: match.index + match[0].length });
    }
  }
  for (const secret of new Set(secrets)) {
    if (!secret?.trim()) continue;
    for (let start = text.indexOf(secret); start !== -1; start = text.indexOf(secret, start + 1)) {
      ranges.push({ start, end: start + secret.length });
    }
  }

  let cursor = 0;
  let result = '';
  for (const { start, end } of ranges.sort((a, b) => a.start - b.start)) {
    if (start >= cursor) result += text.slice(cursor, start) + REDACTED;
    cursor = Math.max(cursor, end);
  }
  return result + text.slice(cursor);
}
