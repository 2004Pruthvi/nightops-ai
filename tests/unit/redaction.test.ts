import { describe, expect, it } from 'vitest';
import { createJsonLogger, redactSecrets } from '../../packages/shared/src/index.js';

describe('redactSecrets', () => {
  it.each(['ghp_', 'github_pat_', 'gho_', 'squ_', 'sqp_', 'sqa_', 'sk-', 'AIza'])('redacts the %s family', (prefix) => {
    expect(redactSecrets(`token=${prefix}synthetic-test-only`, [])).toBe('token=[REDACTED]');
  });

  it('masks bearer credentials, JWTs and multiline keys', () => {
    const bearer = 'Authorization: Bearer simulated-only';
    const jwt = 'eyJ-test.eyJ-payload.signature';
    const pem = ['-----BEGIN FAKE PRIVATE KEY-----', 'not-a-real-key', '-----END FAKE PRIVATE KEY-----'].join('\n');
    expect(redactSecrets(`${bearer}\n${jwt}\n${pem}`, [])).toBe('Authorization: [REDACTED]\n[REDACTED]\n[REDACTED]');
  });

  it('masks overlapping custom values literally and ignores empty values', () => {
    expect(redactSecrets('before a+b.c::still-here after', ['a+b.c', 'b.c::still-here', '', undefined])).toBe('before [REDACTED] after');
  });

  it('produces one valid JSON record with nested redaction and protected envelope fields', () => {
    const lines: string[] = [];
    const log = createJsonLogger({ sink: (line) => { lines.push(line); }, now: () => new Date(0), secrets: ['test"value'] });
    log('info', 'test"value', { level: 'spoofed', nested: [{ Authorization: 'fixture', field: 'test"value' }] });
    expect(lines).toEqual([JSON.stringify({ timestamp: '1970-01-01T00:00:00.000Z', level: 'info',
      message: '[REDACTED]', fields: { level: 'spoofed', nested: [{ Authorization: '[REDACTED]', field: '[REDACTED]' }] } })]);
  });
});
