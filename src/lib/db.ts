import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type {
  CachedPdfDoc,
  DocumentMemory,
  IdeaNote,
  QuizQuestion,
  SavedItem,
  Source,
  SyncBundle,
} from './types';
import { isActiveRecord, mergeSyncBundles } from './syncMerge';

interface StudyCompanionSchema extends DBSchema {
  sources: {
    key: string;
    value: Source;
    indexes: { 'by-updated': number; 'by-url': string };
  };
  savedItems: {
    key: string;
    value: SavedItem;
    indexes: { 'by-source': string; 'by-created': number };
  };
  quizQuestions: {
    key: string;
    value: QuizQuestion;
    indexes: { 'by-source': string; 'by-status': string };
  };
  docMemories: {
    key: string;
    value: DocumentMemory;
    indexes: { 'by-source': string };
  };
  ideas: {
    key: string;
    value: IdeaNote;
    indexes: { 'by-status': string; 'by-source': string };
  };
  pdfDocs: {
    key: string;
    value: CachedPdfDoc;
    indexes: { 'by-opened': number };
  };
}

const DB_NAME = 'study-companion-db';
const DB_VERSION = 1;

let dbPromise: Promise<IDBPDatabase<StudyCompanionSchema>> | null = null;

export function getDb(): Promise<IDBPDatabase<StudyCompanionSchema>> {
  if (!dbPromise) {
    dbPromise = openDB<StudyCompanionSchema>(DB_NAME, DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('sources')) {
          const s = db.createObjectStore('sources', { keyPath: 'id' });
          s.createIndex('by-updated', 'updatedAt');
          s.createIndex('by-url', 'url');
        }
        if (!db.objectStoreNames.contains('savedItems')) {
          const s = db.createObjectStore('savedItems', { keyPath: 'id' });
          s.createIndex('by-source', 'sourceId');
          s.createIndex('by-created', 'createdAt');
        }
        if (!db.objectStoreNames.contains('quizQuestions')) {
          const s = db.createObjectStore('quizQuestions', { keyPath: 'id' });
          s.createIndex('by-source', 'sourceId');
          s.createIndex('by-status', 'status');
        }
        if (!db.objectStoreNames.contains('docMemories')) {
          const s = db.createObjectStore('docMemories', { keyPath: 'id' });
          s.createIndex('by-source', 'sourceId');
        }
        if (!db.objectStoreNames.contains('ideas')) {
          const s = db.createObjectStore('ideas', { keyPath: 'id' });
          s.createIndex('by-status', 'status');
          s.createIndex('by-source', 'sourceId');
        }
        if (!db.objectStoreNames.contains('pdfDocs')) {
          const s = db.createObjectStore('pdfDocs', { keyPath: 'id' });
          s.createIndex('by-opened', 'openedAt');
        }
      },
    });
  }
  return dbPromise;
}

export async function resetDbConnectionForTests(): Promise<void> {
  if (dbPromise) {
    const db = await dbPromise;
    db.close();
    dbPromise = null;
  }
}

// --- Sources ---
export async function upsertSource(source: Source): Promise<Source> {
  const db = await getDb();
  await db.put('sources', source);
  return source;
}

export async function ensureSource(input: {
  id?: string;
  title: string;
  url: string;
  kind: Source['kind'];
  totalPages?: number;
  fingerprint?: string;
}): Promise<Source> {
  const db = await getDb();
  if (input.id) {
    const existing = await db.get('sources', input.id);
    if (existing && !existing.deletedAt) {
      const updated: Source = {
        ...existing,
        title: input.title || existing.title,
        totalPages: input.totalPages ?? existing.totalPages,
        updatedAt: Date.now(),
      };
      await db.put('sources', updated);
      return updated;
    }
  }

  const byUrl = await db.getAllFromIndex('sources', 'by-url', input.url);
  const active = byUrl.find(isActiveRecord);
  if (active) {
    const updated: Source = {
      ...active,
      title: input.title || active.title,
      totalPages: input.totalPages ?? active.totalPages,
      updatedAt: Date.now(),
    };
    await db.put('sources', updated);
    return updated;
  }

  const now = Date.now();
  const created: Source = {
    id: input.id || `src-${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    title: input.title || 'Untitled Source',
    url: input.url,
    kind: input.kind,
    totalPages: input.totalPages,
    fingerprint: input.fingerprint,
    createdAt: now,
    updatedAt: now,
  };
  await db.put('sources', created);
  return created;
}

export async function listSources(includeDeleted = false): Promise<Source[]> {
  const db = await getDb();
  const all = await db.getAll('sources');
  return (includeDeleted ? all : all.filter(isActiveRecord)).sort(
    (a, b) => b.updatedAt - a.updatedAt
  );
}

export async function deleteSource(id: string): Promise<void> {
  const db = await getDb();
  const existing = await db.get('sources', id);
  if (!existing) return;
  const now = Date.now();
  await db.put('sources', { ...existing, updatedAt: now, deletedAt: now });
}

// --- Saved Items ---
export async function upsertSavedItem(item: SavedItem): Promise<SavedItem> {
  const db = await getDb();
  await db.put('savedItems', item);
  return item;
}

export async function listSavedItems(includeDeleted = false): Promise<SavedItem[]> {
  const db = await getDb();
  const all = await db.getAll('savedItems');
  return (includeDeleted ? all : all.filter(isActiveRecord)).sort(
    (a, b) => b.createdAt - a.createdAt
  );
}

export async function deleteSavedItem(id: string): Promise<void> {
  const db = await getDb();
  const existing = await db.get('savedItems', id);
  if (!existing) return;
  const now = Date.now();
  await db.put('savedItems', { ...existing, updatedAt: now, deletedAt: now });
}

// --- Quiz Questions ---
export async function upsertQuizQuestion(q: QuizQuestion): Promise<QuizQuestion> {
  const db = await getDb();
  await db.put('quizQuestions', q);
  return q;
}

export async function listQuizQuestions(
  includeDeleted = false
): Promise<QuizQuestion[]> {
  const db = await getDb();
  const all = await db.getAll('quizQuestions');
  return (includeDeleted ? all : all.filter(isActiveRecord)).sort(
    (a, b) => b.createdAt - a.createdAt
  );
}

export async function deleteQuizQuestion(id: string): Promise<void> {
  const db = await getDb();
  const existing = await db.get('quizQuestions', id);
  if (!existing) return;
  const now = Date.now();
  await db.put('quizQuestions', { ...existing, updatedAt: now, deletedAt: now });
}

// --- Document Memory ---
export async function getDocMemory(sourceId: string): Promise<DocumentMemory | null> {
  const db = await getDb();
  const rows = await db.getAllFromIndex('docMemories', 'by-source', sourceId);
  return rows.find(isActiveRecord) ?? null;
}

export async function upsertDocMemory(mem: DocumentMemory): Promise<DocumentMemory> {
  const db = await getDb();
  await db.put('docMemories', mem);
  return mem;
}

export async function listDocMemories(
  includeDeleted = false
): Promise<DocumentMemory[]> {
  const db = await getDb();
  const all = await db.getAll('docMemories');
  return (includeDeleted ? all : all.filter(isActiveRecord)).sort(
    (a, b) => b.updatedAt - a.updatedAt
  );
}

// --- Idea Notes ---
export async function upsertIdea(idea: IdeaNote): Promise<IdeaNote> {
  const db = await getDb();
  await db.put('ideas', idea);
  return idea;
}

export async function listIdeas(includeDeleted = false): Promise<IdeaNote[]> {
  const db = await getDb();
  const all = await db.getAll('ideas');
  return (includeDeleted ? all : all.filter(isActiveRecord)).sort(
    (a, b) => b.updatedAt - a.updatedAt
  );
}

export async function deleteIdea(id: string): Promise<void> {
  const db = await getDb();
  const existing = await db.get('ideas', id);
  if (!existing) return;
  const now = Date.now();
  await db.put('ideas', { ...existing, updatedAt: now, deletedAt: now });
}

export function countDueIdeas(ideas: IdeaNote[], now = Date.now()): number {
  return ideas.filter(
    (idea) =>
      isActiveRecord(idea) &&
      idea.status === 'revisit' &&
      (idea.revisitAt ?? 0) <= now
  ).length;
}

// --- Local PDF Cache (excluded from Drive Sync) ---
export async function savePdfDoc(doc: CachedPdfDoc): Promise<void> {
  const db = await getDb();
  await db.put('pdfDocs', doc);
}

export async function getPdfDoc(id: string): Promise<CachedPdfDoc | null> {
  const db = await getDb();
  return (await db.get('pdfDocs', id)) ?? null;
}

export async function listPdfDocs(): Promise<CachedPdfDoc[]> {
  const db = await getDb();
  const all = await db.getAll('pdfDocs');
  return all.sort((a, b) => b.openedAt - a.openedAt);
}

export async function deletePdfDoc(id: string): Promise<void> {
  const db = await getDb();
  await db.delete('pdfDocs', id);
}

export async function clearPdfDocs(): Promise<void> {
  const db = await getDb();
  await db.clear('pdfDocs');
}

// --- Search across user's saved notes + ideas (for search_my_notes tool) ---
export interface PersonalNoteHit {
  kind: 'saved_item' | 'idea';
  id: string;
  sourceTitle: string;
  chapterOrPage: string;
  snippet: string;
  score: number;
}

export async function searchPersonalNotes(
  query: string,
  options: { sourceId?: string; scope?: 'doc' | 'all'; limit?: number } = {}
): Promise<PersonalNoteHit[]> {
  const terms = query
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 2);
  if (terms.length === 0) return [];

  const scope = options.scope ?? 'doc';
  const limit = options.limit ?? 6;
  const [items, ideas] = await Promise.all([listSavedItems(), listIdeas()]);
  const hits: PersonalNoteHit[] = [];

  for (const item of items) {
    if (scope === 'doc' && options.sourceId && item.sourceId !== options.sourceId) {
      continue;
    }
    const haystack = `${item.selectedText} ${item.aiResponse} ${item.myNote} ${item.tags.join(' ')}`.toLowerCase();
    let score = 0;
    for (const t of terms) {
      if (haystack.includes(t)) score++;
    }
    if (score > 0) {
      const text = item.myNote ? `Note: ${item.myNote}\nExcerpt: ${item.selectedText}` : item.selectedText;
      hits.push({
        kind: 'saved_item',
        id: item.id,
        sourceTitle: item.sourceTitle,
        chapterOrPage: item.chapterOrPage,
        snippet: text.slice(0, 320),
        score,
      });
    }
  }

  for (const idea of ideas) {
    if (scope === 'doc' && options.sourceId && idea.sourceId !== options.sourceId) {
      continue;
    }
    const haystack = `${idea.title} ${idea.body} ${idea.tags.join(' ')} ${idea.linkedExcerpt ?? ''}`.toLowerCase();
    let score = 0;
    for (const t of terms) {
      if (haystack.includes(t)) score++;
    }
    if (score > 0) {
      hits.push({
        kind: 'idea',
        id: idea.id,
        sourceTitle: idea.sourceTitle || 'Standalone Idea',
        chapterOrPage: idea.chapterOrPage || idea.status,
        snippet: `${idea.title}: ${idea.body}`.slice(0, 320),
        score,
      });
    }
  }

  return hits.sort((a, b) => b.score - a.score).slice(0, limit);
}

// --- Sync Bundle Export / Merge Import ---
export async function exportSyncBundle(): Promise<SyncBundle> {
  const [sources, savedItems, quizQuestions, docMemories, ideas] = await Promise.all([
    listSources(true),
    listSavedItems(true),
    listQuizQuestions(true),
    listDocMemories(true),
    listIdeas(true),
  ]);
  return {
    schemaVersion: 1,
    exportedAt: Date.now(),
    sources,
    savedItems,
    quizQuestions,
    docMemories,
    ideas,
  };
}

export async function importAndMergeSyncBundle(remote: SyncBundle): Promise<SyncBundle> {
  const local = await exportSyncBundle();
  const merged = mergeSyncBundles(local, remote);
  const db = await getDb();

  const tx = db.transaction(
    ['sources', 'savedItems', 'quizQuestions', 'docMemories', 'ideas'],
    'readwrite'
  );
  await Promise.all([
    ...merged.sources.map((r) => tx.objectStore('sources').put(r)),
    ...merged.savedItems.map((r) => tx.objectStore('savedItems').put(r)),
    ...merged.quizQuestions.map((r) => tx.objectStore('quizQuestions').put(r)),
    ...merged.docMemories.map((r) => tx.objectStore('docMemories').put(r)),
    ...merged.ideas.map((r) => tx.objectStore('ideas').put(r)),
  ]);
  await tx.done;

  return merged;
}

export async function getStorageStats(): Promise<{
  sources: number;
  savedItems: number;
  quizQuestions: number;
  docMemories: number;
  ideas: number;
  pdfDocs: number;
  pdfPagesTotal: number;
}> {
  const [sources, savedItems, quizQuestions, docMemories, ideas, pdfDocs] =
    await Promise.all([
      listSources(),
      listSavedItems(),
      listQuizQuestions(),
      listDocMemories(),
      listIdeas(),
      listPdfDocs(),
    ]);
  return {
    sources: sources.length,
    savedItems: savedItems.length,
    quizQuestions: quizQuestions.length,
    docMemories: docMemories.length,
    ideas: ideas.length,
    pdfDocs: pdfDocs.length,
    pdfPagesTotal: pdfDocs.reduce((acc, d) => acc + d.totalPages, 0),
  };
}
