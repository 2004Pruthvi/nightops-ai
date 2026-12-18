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

export async function boundedTailBody(response: Response, maxBytes: number, maxDownloadBytes = 2_000_000): Promise<{ text: string; truncated: boolean }> {
  const reader = response.body?.getReader();
  if (!reader) return { text: '', truncated: false };
  // Keep one extra byte to tell whether the retained window starts on a line boundary.
  const tail = Buffer.alloc(Math.min(maxBytes + 1, maxDownloadBytes));
  let downloaded = 0;
  try {
    while (downloaded < maxDownloadBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      const length = Math.min(value.length, maxDownloadBytes - downloaded);
      const skip = Math.max(0, length - tail.length);
      const start = (downloaded + skip) % tail.length;
      const first = Math.min(length - skip, tail.length - start);
      tail.set(value.subarray(skip, skip + first), start);
      tail.set(value.subarray(skip + first, length));
      downloaded += length;
    }
    // Do not read past the cap to check for EOF; treat a capped download as truncated.
    const capped = downloaded === maxDownloadBytes;
    if (capped) void reader.cancel().catch(() => undefined);
    const offset = downloaded >= tail.length ? downloaded % tail.length : 0;
    let bytes = offset ? Buffer.concat([tail.subarray(offset), tail.subarray(0, offset)])
      : tail.subarray(0, Math.min(downloaded, tail.length));
    const cropped = downloaded > maxBytes;
    if (cropped) {
      const newline = bytes.indexOf(0x0a);
      bytes = bytes.subarray(newline < 0 ? bytes.length : newline + 1);
    }
    // The download cap can also split a credential on the last line.
    if (capped) bytes = bytes.subarray(0, bytes.lastIndexOf(0x0a) + 1);
    return { text: bytes.toString('utf8'), truncated: capped || cropped };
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
