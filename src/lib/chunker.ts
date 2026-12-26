import type { DocChunk, PdfPageText, PdfTocEntry } from './types';

export interface ChunkerOptions {
  targetChars?: number;  // ~450 tokens ~= 1800 chars
  overlapChars?: number; // ~80 tokens ~= 320 chars
}

const DEFAULT_TARGET_CHARS = 1800;
const DEFAULT_OVERLAP_CHARS = 320;

export function normalizeWhitespace(text: string): string {
  return text
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function splitParagraphs(text: string): string[] {
  const clean = normalizeWhitespace(text);
  if (!clean) return [];
  return clean
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
}

function sliceWithOverlap(
  paragraphs: string[],
  targetChars: number,
  overlapChars: number
): string[] {
  const out: string[] = [];
  let current = '';

  const flush = () => {
    const trimmed = current.trim();
    if (trimmed) out.push(trimmed);
  };

  for (const para of paragraphs) {
    if (para.length > targetChars * 1.35) {
      // Single oversized paragraph: split on sentence-ish boundaries
      if (current.trim()) {
        flush();
        const tail = current.slice(-overlapChars).trim();
        current = tail;
      }
      const sentences = para.match(/[^.!?]+[.!?]+(?:\s|$)|[^.!?]+$/g) || [para];
      for (const sent of sentences) {
        if ((current + ' ' + sent).trim().length > targetChars && current.trim()) {
          flush();
          const tail = current.slice(-overlapChars).trim();
          current = tail ? `${tail} ${sent.trim()}` : sent.trim();
        } else {
          current = current ? `${current} ${sent.trim()}` : sent.trim();
        }
      }
      continue;
    }

    const candidate = current ? `${current}\n\n${para}` : para;
    if (candidate.length > targetChars && current.trim()) {
      flush();
      const tail = overlapChars > 0 ? current.slice(-overlapChars).trim() : '';
      current = tail ? `${tail}\n\n${para}` : para;
    } else {
      current = candidate;
    }
  }

  flush();
  return out;
}

export interface SectionBlock {
  sectionId: string;
  label: string;
  text: string;
}

export function chunkSections(
  sections: SectionBlock[],
  options: ChunkerOptions = {}
): DocChunk[] {
  const targetChars = options.targetChars ?? DEFAULT_TARGET_CHARS;
  const overlapChars = options.overlapChars ?? DEFAULT_OVERLAP_CHARS;
  const chunks: DocChunk[] = [];
  let chunkIndex = 0;

  for (const section of sections) {
    const paragraphs = splitParagraphs(section.text);
    if (paragraphs.length === 0) continue;

    const pieces = sliceWithOverlap(paragraphs, targetChars, overlapChars);
    for (const piece of pieces) {
      chunks.push({
        chunkIndex: chunkIndex++,
        sectionId: section.sectionId,
        label: section.label,
        text: piece,
      });
    }
  }

  return chunks;
}

export function resolveChapterForPage(
  pageNumber: number,
  toc: PdfTocEntry[]
): string {
  if (!toc || toc.length === 0) return `p. ${pageNumber}`;
  let current: PdfTocEntry | null = null;
  for (const entry of toc) {
    if (entry.pageNumber <= pageNumber) {
      if (!current || entry.pageNumber >= current.pageNumber) {
        current = entry;
      }
    }
  }
  return current ? `${current.title} (p. ${pageNumber})` : `p. ${pageNumber}`;
}

export function chunkPdfPages(
  pages: PdfPageText[],
  toc: PdfTocEntry[] = [],
  options: ChunkerOptions = {}
): DocChunk[] {
  const targetChars = options.targetChars ?? DEFAULT_TARGET_CHARS;
  const overlapChars = options.overlapChars ?? DEFAULT_OVERLAP_CHARS;
  const chunks: DocChunk[] = [];
  let chunkIndex = 0;

  for (const page of pages) {
    const paragraphs = splitParagraphs(page.text);
    if (paragraphs.length === 0) continue;

    const label = resolveChapterForPage(page.pageNumber, toc);
    const pieces = sliceWithOverlap(paragraphs, targetChars, overlapChars);
    for (const piece of pieces) {
      chunks.push({
        chunkIndex: chunkIndex++,
        sectionId: `p-${page.pageNumber}`,
        label,
        pageNumber: page.pageNumber,
        text: piece,
      });
    }
  }

  return chunks;
}

export function findBestChunkIndex(
  chunks: DocChunk[],
  needle: string,
  preferredPage?: number
): number {
  if (chunks.length === 0) return 0;

  const trimmed = needle.trim().toLowerCase().slice(0, 180);
  if (!trimmed) {
    if (preferredPage !== undefined) {
      const idx = chunks.findIndex((c) => c.pageNumber === preferredPage);
      if (idx >= 0) return idx;
    }
    return 0;
  }

  const probe = trimmed.slice(0, 60);
  const exactIdx = chunks.findIndex((c) => c.text.toLowerCase().includes(probe));
  if (exactIdx >= 0) return exactIdx;

  // Token overlap fallback biased by preferredPage
  const words = new Set(
    trimmed
      .split(/\W+/)
      .filter((w) => w.length >= 3)
  );
  if (words.size === 0) {
    if (preferredPage !== undefined) {
      const idx = chunks.findIndex((c) => c.pageNumber === preferredPage);
      if (idx >= 0) return idx;
    }
    return 0;
  }

  let bestIdx = 0;
  let bestScore = -1;
  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i];
    if (preferredPage !== undefined && chunk.pageNumber !== undefined && chunk.pageNumber !== preferredPage) {
      continue;
    }
    const lower = chunk.text.toLowerCase();
    let score = 0;
    for (const w of words) {
      if (lower.includes(w)) score++;
    }
    if (score > bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }

  if (bestScore > 0) return bestIdx;
  if (preferredPage !== undefined) {
    const idx = chunks.findIndex((c) => c.pageNumber === preferredPage);
    if (idx >= 0) return idx;
  }
  return 0;
}
