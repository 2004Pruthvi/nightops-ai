import { redactSecrets, secretEnvKeys } from '@nightops/shared';

export function safeText(value: unknown, ...secrets: (string | undefined)[]): string {
  return redactSecrets(value instanceof Error ? value.message : String(value), [...secretEnvKeys.map((key) => process.env[key]), ...secrets]);
}

export function httpUrl(value: string | URL): URL {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Expected an HTTP(S) URL without credentials');
  return url;
}

export function deadlineMs(value: number): number {
  if (!Number.isInteger(value) || value < 1 || value > 2_147_483_647) throw new Error('Expected a positive timeout in milliseconds');
  return value;
}

export async function withDeadline<T>(ms: number, action: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const timeout = new Promise<never>((_, reject) => {
    controller.signal.addEventListener('abort', () => { reject(new Error('Request timed out')); }, { once: true });
  });
  const timer = setTimeout(() => { controller.abort(); }, deadlineMs(ms));
  try { return await Promise.race([action(controller.signal), timeout]); }
  finally { clearTimeout(timer); }
}

export async function boundedBody(response: Response, maxBytes: number): Promise<{ text: string; truncated: boolean }> {
  const reader = response.body?.getReader();
  if (!reader) return { text: '', truncated: false };
  const decoder = new TextDecoder();
  let text = '';
  let remaining = maxBytes;
  try {
    let next = await reader.read();
    while (!next.done) {
      if (next.value.length > remaining) {
        void reader.cancel().catch(() => undefined);
        return { text: text + decoder.decode(next.value.subarray(0, remaining), { stream: true }), truncated: true };
      }
      text += decoder.decode(next.value, { stream: true });
      remaining -= next.value.length;
      next = await reader.read();
    }
    return { text: text + decoder.decode(), truncated: false };
  } finally { reader.releaseLock(); }
}

export function discardBody(response: Response): void {
  void response.body?.cancel().catch(() => undefined);
}

export async function jsonBody(response: Response): Promise<unknown> {
  const body = await boundedBody(response, 2_000_000);
  if (body.truncated) throw new Error('API response exceeded the size limit');
  try { return JSON.parse(body.text) as unknown; }
  catch { throw new Error('Invalid API JSON response'); }
}
