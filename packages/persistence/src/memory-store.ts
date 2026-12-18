import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { SqliteBrainMemoryBackend } from '@future-agi/omega-core';
import type { MemoryBackendHit, MemoryBackendItem } from '@future-agi/omega-memory/machinery';
import { redactSecrets, type EvidencePassport, type IncidentOutcome, type ShiftRun } from '@nightops/shared';

export interface IncidentLesson {
  incidentId: string;
  repository: string;
  failureCategory: EvidencePassport['whatFailed']['category'];
  target: string;
  outcomeStage: IncidentOutcome;
  rootCause: string;
  resolutionSummary: string;
  tags: readonly string[];
  mode?: ShiftRun['mode'];
}

export interface LessonHit { id: string; content: string; score: number; tags: string[] }
const clean = (text: string) => redactSecrets(text);
const maxHits = 16;

function cleanHit(hit: MemoryBackendHit): LessonHit {
  return { id: clean(hit.id), content: clean(hit.content), score: hit.score, tags: hit.tags.map(clean) };
}

export class NightOpsLessonMemory {
  private constructor(private readonly backend: SqliteBrainMemoryBackend) {}

  static async open(path: string): Promise<NightOpsLessonMemory> {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    return new NightOpsLessonMemory(await SqliteBrainMemoryBackend.open(path));
  }

  async rememberIncidentLesson({ incidentId, repository, failureCategory, target, outcomeStage, rootCause, resolutionSummary,
    tags, mode = 'SHIFT' }: IncidentLesson): Promise<string> {
    const id = `lesson-${createHash('sha256').update(JSON.stringify([mode, clean(incidentId)])).digest('hex')}`;
    // Omega inserts (rather than upserts) by ID. A resumed briefing can reuse a lesson already written before the crash.
    if (await this.backend.reinforce(id)) return id;
    const itemTags = [...new Set([repository, failureCategory, target, ...tags].map(clean))];
    const item: MemoryBackendItem = {
      id, tags: itemTags, metadata: { mode },
      content: clean(`Mode: ${mode}\nIncident: ${incidentId}\nRepository: ${repository}\nFailure: ${failureCategory}\nTarget: ${target}\nOutcome: ${outcomeStage}\nProbable cause: ${rootCause}\nResolution: ${resolutionSummary}`),
    };
    const candidates = await this.backend.retrieve(clean(`${repository} ${failureCategory} ${target} ${rootCause}`), maxHits);
    const { id: storedId } = await this.backend.store(item);
    const repositoryTag = clean(repository).toLowerCase();
    const targetTag = clean(target).toLowerCase();
    const categoryTag = clean(failureCategory).toLowerCase();
    for (const hit of candidates.filter((hit) => {
      if (hit.id === id || hit.metadata?.mode !== mode) return false;
      const relatedTags = hit.tags.map((tag) => tag.toLowerCase());
      return relatedTags.includes(repositoryTag) && (relatedTags.includes(targetTag) || relatedTags.includes(categoryTag));
    }).slice(0, 4)) {
      await this.backend.associate(storedId, hit.id);
    }
    return storedId;
  }

  async recallSimilarLessons(query: string, limit = 5, mode?: ShiftRun['mode']): Promise<LessonHit[]> {
    const bounded = Number.isFinite(limit) ? Math.max(0, Math.min(maxHits, Math.trunc(limit))) : 0;
    const safe = clean(query).trim().slice(0, 2_048);
    if (!bounded || !safe) return [];
    const hits = await this.backend.retrieve(safe, mode === undefined ? bounded : maxHits);
    return hits.filter(({ metadata }) => mode === undefined || metadata?.mode === mode).slice(0, bounded).map(cleanHit);
  }

  close(): void { this.backend.close(); }
}
