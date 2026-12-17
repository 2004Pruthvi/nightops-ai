import type { ServerResponse } from 'node:http';
import { redactJsonRecord } from '@nightops/shared';
import type { FastifyInstance } from 'fastify';

const unavailable = 'event: unavailable\ndata: {"error":"NightOps data temporarily unavailable"}\n\n';

export function registerStream(server: FastifyInstance, intervalMs: number, snapshot: () => object): () => void {
  const clients = new Set<ServerResponse>();
  let timer: NodeJS.Timeout | undefined;
  function frame(): string {
    try { return `event: snapshot\ndata: ${JSON.stringify(redactJsonRecord(snapshot()))}\n\n`; }
    catch { return unavailable; }
  }
  function broadcast(): void {
    if (!clients.size) return;
    const data = frame();
    for (const stream of clients) {
      if (stream.writableNeedDrain) stream.destroy();
      else stream.write(data);
    }
  }
  function stopTimer(): void {
    clearInterval(timer);
    timer = undefined;
  }
  server.addHook('preClose', (done) => {
    stopTimer();
    for (const stream of clients) stream.end();
    clients.clear();
    done();
  });
  server.get('/api/stream', (request, reply) => {
    reply.headers({ 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive', 'X-Accel-Buffering': 'no', Vary: 'Origin' });
    const { origin } = request.headers;
    if (origin && /^http:\/\/(?:localhost|127\.0\.0\.1):\d{1,5}$/.test(origin)) {
      reply.header('Access-Control-Allow-Origin', origin);
    }
    const stream = reply.raw;
    reply.hijack();
    for (const [name, value] of Object.entries(reply.getHeaders())) {
      if (value !== undefined) stream.setHeader(name, value);
    }
    stream.writeHead(200);
    clients.add(stream);
    stream.once('close', () => {
      clients.delete(stream);
      if (!clients.size) stopTimer();
    });
    timer ??= setInterval(broadcast, intervalMs).unref();
    stream.write(frame());
  });
  return broadcast;
}
