import type { SyncBundle, SyncMeta } from './types';

export function mergeRecordList<T extends SyncMeta>(local: T[], remote: T[]): T[] {
  const byId = new Map<string, T>();

  for (const item of local) {
    byId.set(item.id, item);
  }

  for (const incoming of remote) {
    const existing = byId.get(incoming.id);
    if (!existing) {
      byId.set(incoming.id, incoming);
      continue;
    }

    // Latest modification timestamp wins (covers both edits and deletedAt tombstones).
    if (incoming.updatedAt > existing.updatedAt) {
      byId.set(incoming.id, incoming);
    } else if (incoming.updatedAt === existing.updatedAt) {
      // Deterministic tie-breaker: tombstone wins if timestamps are identical.
      if ((incoming.deletedAt ?? 0) > (existing.deletedAt ?? 0)) {
        byId.set(incoming.id, incoming);
      }
    }
  }

  return Array.from(byId.values()).sort((a, b) => a.createdAt - b.createdAt);
}

export function mergeSyncBundles(local: SyncBundle, remote: SyncBundle): SyncBundle {
  return {
    schemaVersion: 1,
    exportedAt: Math.max(local.exportedAt, remote.exportedAt, Date.now()),
    sources: mergeRecordList(local.sources, remote.sources),
    savedItems: mergeRecordList(local.savedItems, remote.savedItems),
    quizQuestions: mergeRecordList(local.quizQuestions, remote.quizQuestions),
    docMemories: mergeRecordList(local.docMemories, remote.docMemories),
    ideas: mergeRecordList(local.ideas, remote.ideas),
  };
}

export function isActiveRecord<T extends SyncMeta>(record: T): boolean {
  return !record.deletedAt;
}
