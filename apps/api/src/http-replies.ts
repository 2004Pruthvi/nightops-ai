import { IncidentIdSchema, redactJsonRecord } from '@nightops/shared';
import type { FastifyReply } from 'fastify';
import { z } from 'zod';

export const controlBody = z.strictObject({ action: z.enum(['pause', 'resume', 'stop']), reason: z.string().trim().max(300).optional() });
export const controlStates = { pause: 'PAUSED', resume: 'RUNNING', stop: 'STOPPED' } as const;
export const incidentParam = z.strictObject({ incidentId: IncidentIdSchema });
export const invalid = (reply: FastifyReply) => reply.code(400).send(redactJsonRecord({ error: 'Invalid request' }));
export const notFound = (reply: FastifyReply) => reply.code(404).send(redactJsonRecord({ error: 'Not Found' }));
export const noPassport = (reply: FastifyReply) => reply.code(409).send(redactJsonRecord({ error: 'No persisted Evidence Passport for this incident' }));
