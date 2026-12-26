import type { RecentHistoryEntry } from './types';

export const HISTORY_KEY = 'sidenote_recent_history_v1';
export const MAX_HISTORY = 10;
export const MAX_TURNS = 12;
export const MAX_EXCERPT_CHARS = 1200;

let writeChain: Promise<void> = Promise.resolve();

function hasLocalStorage(): boolean {
  return typeof chrome !== 'undefined' && Boolean(chrome.storage?.local);
}

function sanitizeEntry(entry: RecentHistoryEntry): RecentHistoryEntry {
  return {
    ...entry,
    selectedText: (entry.selectedText || '').slice(0, MAX_EXCERPT_CHARS),
    turns: (entry.turns || []).slice(-MAX_TURNS),
  };
}

export async function loadRecentHistory(): Promise<RecentHistoryEntry[]> {
  if (!hasLocalStorage()) return [];
  try {
    const raw = await chrome.storage.local.get(HISTORY_KEY);
    const list = raw[HISTORY_KEY];
    return Array.isArray(list) ? (list as RecentHistoryEntry[]) : [];
  } catch {
    return [];
  }
}

export function upsertRecentHistory(
  entry: RecentHistoryEntry
): Promise<RecentHistoryEntry[]> {
  if (!hasLocalStorage()) return Promise.resolve([]);
  let result: RecentHistoryEntry[] = [];
  const task = writeChain.catch(() => {}).then(async () => {
    const current = await loadRecentHistory();
    const existing = current.find((e) => e.id === entry.id);
    const nextEntry = sanitizeEntry({
      ...entry,
      createdAt: existing ? existing.createdAt : entry.createdAt,
      savedItemId: entry.savedItemId ?? existing?.savedItemId,
      quizDrafts:
        entry.quizDrafts !== undefined ? entry.quizDrafts : existing?.quizDrafts,
      sourceId: entry.sourceId ?? existing?.sourceId,
    });
    const rest = current.filter((e) => e.id !== entry.id);
    result = [nextEntry, ...rest].slice(0, MAX_HISTORY);
    await chrome.storage.local.set({ [HISTORY_KEY]: result });
  });
  writeChain = task;
  return task.then(() => result);
}

export function markHistorySaved(
  id: string,
  savedItemId: string
): Promise<void> {
  if (!id || !hasLocalStorage()) return Promise.resolve();
  const task = writeChain.catch(() => {}).then(async () => {
    const current = await loadRecentHistory();
    const idx = current.findIndex((e) => e.id === id);
    if (idx < 0) return;
    const next = [...current];
    next[idx] = { ...next[idx], savedItemId };
    await chrome.storage.local.set({ [HISTORY_KEY]: next });
  });
  writeChain = task;
  return task;
}

export function removeRecentHistory(id: string): Promise<void> {
  if (!hasLocalStorage()) return Promise.resolve();
  const task = writeChain.catch(() => {}).then(async () => {
    const current = await loadRecentHistory();
    const next = current.filter((e) => e.id !== id);
    await chrome.storage.local.set({ [HISTORY_KEY]: next });
  });
  writeChain = task;
  return task;
}

export function clearRecentHistory(): Promise<void> {
  if (!hasLocalStorage()) return Promise.resolve();
  const task = writeChain.catch(() => {}).then(async () => {
    await chrome.storage.local.set({ [HISTORY_KEY]: [] });
  });
  writeChain = task;
  return task;
}

export function onRecentHistoryChanged(
  callback: (items: RecentHistoryEntry[]) => void
): () => void {
  if (typeof chrome === 'undefined' || !chrome.storage?.onChanged) {
    return () => {};
  }
  const listener = (
    changes: Record<string, chrome.storage.StorageChange>,
    area: string
  ) => {
    if (area === 'local' && changes[HISTORY_KEY]) {
      const next = changes[HISTORY_KEY].newValue;
      callback(Array.isArray(next) ? (next as RecentHistoryEntry[]) : []);
    }
  };
  chrome.storage.onChanged.addListener(listener);
  return () => chrome.storage.onChanged.removeListener(listener);
}

export function isHttpUrl(url: string): boolean {
  if (!url) return false;
  return url.startsWith('http://') || url.startsWith('https://');
}

export function formatRelativeTime(timestamp: number, now = Date.now()): string {
  const diff = Math.max(0, now - timestamp);
  if (diff < 60_000) return 'just now';
  const mins = Math.floor(diff / 60_000);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  const days = Math.floor(hrs / 24);
  return `${days}d`;
}
