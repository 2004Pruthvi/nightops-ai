import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { SqliteOmegaDurableTaskJournalStore, SqliteWorkflowRunStore } from '@future-agi/omega-core';

export * from './database.js';
export * from './memory-store.js';
export * from './run-log.js';

export async function openOmegaWorkflowStores(dbPath: string) {
  if (dbPath !== ':memory:') mkdirSync(dirname(dbPath), { recursive: true });
  const workflowRunStore = await SqliteWorkflowRunStore.open(dbPath);
  try {
    const durableTaskJournalStore = await SqliteOmegaDurableTaskJournalStore.open(dbPath);
    return {
      workflowRunStore, durableTaskJournalStore,
      close() {
        try { durableTaskJournalStore.close(); }
        finally { workflowRunStore.close(); }
      },
    };
  } catch (error) {
    workflowRunStore.close();
    throw error;
  }
}

export type OmegaWorkflowStores = Awaited<ReturnType<typeof openOmegaWorkflowStores>>;

// Load the published memory SDK only when a persistence adapter needs it.
export function loadOmegaMemory() {
  return import('@future-agi/omega-memory');
}
