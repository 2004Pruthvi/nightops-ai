import { readFileSync } from 'node:fs';
import { extname } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { existingArtifact } from './read-artifacts.js';

const contentTypes = new Map([
  ['.html', 'text/html; charset=utf-8'], ['.js', 'text/javascript; charset=utf-8'], ['.css', 'text/css; charset=utf-8'],
  ['.svg', 'image/svg+xml'], ['.woff2', 'font/woff2'], ['.woff', 'font/woff'], ['.png', 'image/png'], ['.ico', 'image/x-icon'],
]);

function requestPath(url: string): string | undefined {
  try {
    const path = decodeURIComponent(url.split('?', 1)[0] ?? '');
    if (!path.startsWith('/') || path.startsWith('//') || path.includes('\\') || path.includes('\0') ||
        path.split('/').some((part) => part === '.' || part === '..')) return undefined;
    return path;
  } catch { return undefined; }
}

export function registerStatic(server: FastifyInstance, directory: string): void {
  server.setNotFoundHandler((request, reply) => {
    const path = requestPath(request.raw.url ?? request.url);
    if (request.method !== 'GET' || !path || path === '/api' || path.startsWith('/api/')) {
      return reply.code(404).send({ error: 'Not Found' });
    }
    const name = path.startsWith('/assets/') ? path.slice(1)
      : path === '/' || request.headers.accept?.includes('text/html') ? 'index.html' : null;
    const asset = name && existingArtifact(directory, name);
    if (!asset || !existingArtifact(directory, 'index.html')) return reply.code(404).send({ error: 'Not Found' });
    return reply.type(contentTypes.get(extname(asset)) ?? 'application/octet-stream').send(readFileSync(asset));
  });
}
