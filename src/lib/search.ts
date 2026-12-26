import type { DocChunk, SearchHit } from './types';

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'are', 'but', 'not', 'you', 'all', 'can', 'had', 'her',
  'was', 'one', 'our', 'out', 'has', 'have', 'been', 'will', 'with', 'this',
  'that', 'from', 'they', 'what', 'when', 'where', 'which', 'their', 'there',
  'about', 'would', 'could', 'should', 'into', 'than', 'then', 'them', 'some',
  'more', 'very', 'just', 'like', 'also', 'does', 'did', 'being', 'such', 'how',
]);

export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 2 && !STOP_WORDS.has(t));
}

export interface SearchOptions {
  scope?: 'backward' | 'all';
  anchorIndex?: number;
  anchorPage?: number;
  topK?: number;
  snippetChars?: number;
}

function makeSnippet(text: string, queryTerms: string[], maxChars: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxChars) return clean;

  const lower = clean.toLowerCase();
  let hitPos = -1;
  for (const term of queryTerms) {
    const idx = lower.indexOf(term);
    if (idx >= 0 && (hitPos < 0 || idx < hitPos)) {
      hitPos = idx;
    }
  }

  if (hitPos < 0) return clean.slice(0, maxChars).trim() + '…';

  const start = Math.max(0, hitPos - Math.floor(maxChars * 0.35));
  const end = Math.min(clean.length, start + maxChars);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < clean.length ? '…' : '';
  return `${prefix}${clean.slice(start, end).trim()}${suffix}`;
}

export function searchChunksBM25(
  chunks: DocChunk[],
  query: string,
  options: SearchOptions = {}
): SearchHit[] {
  const queryTerms = Array.from(new Set(tokenize(query)));
  if (chunks.length === 0 || queryTerms.length === 0) return [];

  const scope = options.scope ?? 'backward';
  const topK = options.topK ?? 5;
  const snippetChars = options.snippetChars ?? 360;

  const pool = chunks.filter((chunk) => {
    if (scope === 'all') return true;
    if (options.anchorPage !== undefined && chunk.pageNumber !== undefined) {
      return chunk.pageNumber <= options.anchorPage;
    }
    if (options.anchorIndex !== undefined) {
      return chunk.chunkIndex <= options.anchorIndex;
    }
    return true;
  });

  if (pool.length === 0) return [];

  const docs = pool.map((chunk) => {
    const tokens = tokenize(chunk.text);
    const labelTokens = tokenize(chunk.label);
    const tf = new Map<string, number>();
    for (const t of tokens) tf.set(t, (tf.get(t) ?? 0) + 1);
    for (const t of labelTokens) tf.set(t, (tf.get(t) ?? 0) + 0.5);
    return { chunk, tf, length: Math.max(1, tokens.length) };
  });

  const avgdl = docs.reduce((acc, d) => acc + d.length, 0) / docs.length;
  const df = new Map<string, number>();
  for (const term of queryTerms) {
    let count = 0;
    for (const d of docs) {
      if ((d.tf.get(term) ?? 0) > 0) count++;
    }
    df.set(term, count);
  }

  const k1 = 1.5;
  const b = 0.75;
  const N = docs.length;

  const phraseLower = query.trim().toLowerCase();
  const scored: SearchHit[] = [];

  for (const d of docs) {
    let score = 0;
    for (const term of queryTerms) {
      const freq = d.tf.get(term) ?? 0;
      if (freq === 0) continue;
      const docFreq = df.get(term) ?? 0;
      const idf = Math.log((N - docFreq + 0.5) / (docFreq + 0.5) + 1);
      const denom = freq + k1 * (1 - b + b * (d.length / avgdl));
      score += idf * ((freq * (k1 + 1)) / denom);
    }

    if (score <= 0) continue;

    // Slight boost for exact phrase match
    if (phraseLower.length >= 4 && d.chunk.text.toLowerCase().includes(phraseLower)) {
      score *= 1.35;
    }

    scored.push({
      chunkIndex: d.chunk.chunkIndex,
      sectionId: d.chunk.sectionId,
      label: d.chunk.label,
      pageNumber: d.chunk.pageNumber,
      score: Number(score.toFixed(4)),
      snippet: makeSnippet(d.chunk.text, queryTerms, snippetChars),
    });
  }

  return scored
    .sort((a, bHit) => bHit.score - a.score || a.chunkIndex - bHit.chunkIndex)
    .slice(0, topK);
}
