import Fastify from 'fastify';

export function buildServer() {
  const server = Fastify();
  server.get('/health', () => ({ status: 'ok', service: 'nightops-api' }));
  return server;
}
