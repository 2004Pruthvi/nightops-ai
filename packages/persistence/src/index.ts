import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { SqliteDurableRunStore, SqliteOmegaDurableTaskJournalStore, SqliteWorkflowRunStore } from '@future-agi/omega-core';

export * from './control-store.js';
export * from './database.js';
export * from './memory-store.js';
export * from './run-log.js';

export async function openOmegaWorkflowStores(dbPath: string) {
  if (dbPath !== ':memory:') mkdirSync(dirname(dbPath), { recursive: true });
  const workflowRunStore = await SqliteWorkflowRunStore.open(dbPath);
  try {
    const durableTaskJournalStore = await SqliteOmegaDurableTaskJournalStore.open(dbPath);
    try {
      const durableRunStore = await SqliteDurableRunStore.open(dbPath);
      return {
        workflowRunStore, durableTaskJournalStore, durableRunStore,
        close() {
          try { durableRunStore.close(); }
          finally {
            try { durableTaskJournalStore.close(); }
            finally { workflowRunStore.close(); }
          }
        },
      };
    } catch (error) {
      durableTaskJournalStore.close();
      throw error;
    }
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
