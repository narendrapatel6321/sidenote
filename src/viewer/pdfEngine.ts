import * as pdfjsLib from 'pdfjs-dist';
import { chunkPdfPages, normalizeWhitespace } from '../lib/chunker';
import { getPdfDoc, savePdfDoc } from '../lib/db';
import type { CachedPdfDoc, PdfPageText, PdfTocEntry } from '../lib/types';

// Local bundled worker (zero CDN — MV3 compliant)
if (typeof chrome !== 'undefined' && chrome.runtime?.getURL) {
  pdfjsLib.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL('pdfjs/pdf.worker.min.mjs');
}

export interface LoadedPdfHandle {
  docId: string;
  title: string;
  sourceUrl: string;
  totalPages: number;
  pdf: pdfjsLib.PDFDocumentProxy;
  toc: PdfTocEntry[];
  cached: CachedPdfDoc | null;
}

async function flattenOutline(
  pdf: pdfjsLib.PDFDocumentProxy,
  items: Awaited<ReturnType<pdfjsLib.PDFDocumentProxy['getOutline']>>,
  out: PdfTocEntry[] = []
): Promise<PdfTocEntry[]> {
  if (!items) return out;
  for (const item of items) {
    try {
      let pageNumber = 1;
      if (item.dest) {
        const dest =
          typeof item.dest === 'string'
            ? await pdf.getDestination(item.dest)
            : item.dest;
        if (Array.isArray(dest) && dest[0]) {
          const idx = await pdf.getPageIndex(dest[0] as Parameters<typeof pdf.getPageIndex>[0]);
          pageNumber = idx + 1;
        }
      }
      if (item.title?.trim()) {
        out.push({ title: item.title.trim(), pageNumber });
      }
      if (item.items && item.items.length > 0) {
        await flattenOutline(pdf, item.items, out);
      }
    } catch {
      // Skip malformed outline entry
    }
  }
  return out;
}

async function computeFallbackFingerprint(data: ArrayBuffer, name: string): Promise<string> {
  const bytes = new Uint8Array(data);
  const sample = `${name}|${bytes.length}|${bytes[0] ?? 0}|${bytes[Math.floor(bytes.length / 2)] ?? 0}|${bytes[bytes.length - 1] ?? 0}`;
  let hash = 2166136261;
  for (let i = 0; i < sample.length; i++) {
    hash ^= sample.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `pdf-${(hash >>> 0).toString(16)}`;
}

export async function openPdfFromBuffer(
  data: ArrayBuffer,
  title: string,
  sourceUrl: string
): Promise<LoadedPdfHandle> {
  const cMapUrl =
    typeof chrome !== 'undefined' && chrome.runtime?.getURL
      ? chrome.runtime.getURL('pdfjs/cmaps/')
      : undefined;
  const standardFontDataUrl =
    typeof chrome !== 'undefined' && chrome.runtime?.getURL
      ? chrome.runtime.getURL('pdfjs/standard_fonts/')
      : undefined;

  const task = pdfjsLib.getDocument({
    data: new Uint8Array(data.slice(0)),
    cMapUrl,
    cMapPacked: Boolean(cMapUrl),
    standardFontDataUrl,
  });
  const pdf = await task.promise;

  const docId =
    pdf.fingerprints?.[0] || (await computeFallbackFingerprint(data, title));

  const outlineRaw = await pdf.getOutline().catch(() => null);
  const toc = outlineRaw
    ? (await flattenOutline(pdf, outlineRaw)).sort(
        (a, b) => a.pageNumber - b.pageNumber
      )
    : [];

  const cached = await getPdfDoc(docId);

  return {
    docId,
    title: title.replace(/\.pdf$/i, ''),
    sourceUrl: sourceUrl || `pdf://${docId}`,
    totalPages: pdf.numPages,
    pdf,
    toc,
    cached,
  };
}

export async function extractPageText(
  pdf: pdfjsLib.PDFDocumentProxy,
  pageNumber: number
): Promise<string> {
  const page = await pdf.getPage(pageNumber);
  const content = await page.getTextContent();
  const lines: string[] = [];
  let lastY: number | null = null;
  let currentLine = '';

  for (const item of content.items) {
    if (!('str' in item)) continue;
    const y = Math.round(item.transform?.[5] ?? 0);
    if (lastY !== null && Math.abs(y - lastY) > 6) {
      if (currentLine.trim()) lines.push(currentLine.trim());
      if (Math.abs(y - lastY) > 18) lines.push('');
      currentLine = item.str;
    } else {
      currentLine += (currentLine && !currentLine.endsWith(' ') ? ' ' : '') + item.str;
    }
    lastY = y;
  }
  if (currentLine.trim()) lines.push(currentLine.trim());
  return normalizeWhitespace(lines.join('\n'));
}

/**
 * Progressive non-blocking background indexer.
 * Yields to the event loop every 5 pages so scrolling stays smooth.
 */
export async function indexPdfInBackground(
  handle: LoadedPdfHandle,
  onProgress: (indexed: number, total: number) => void,
  shouldAbort: () => boolean
): Promise<CachedPdfDoc | null> {
  if (handle.cached && handle.cached.pages.length === handle.totalPages) {
    await savePdfDoc({ ...handle.cached, openedAt: Date.now() });
    onProgress(handle.totalPages, handle.totalPages);
    return handle.cached;
  }

  const pages: PdfPageText[] = [];
  for (let p = 1; p <= handle.totalPages; p++) {
    if (shouldAbort()) return null;
    const text = await extractPageText(handle.pdf, p);
    pages.push({ pageNumber: p, text });

    if (p % 5 === 0 || p === handle.totalPages) {
      onProgress(p, handle.totalPages);
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }

  // Scanned / image-only PDF detection across sampled pages
  const sampleCount = Math.min(10, pages.length);
  const avgChars =
    sampleCount > 0
      ? pages.slice(0, sampleCount).reduce((acc, p) => acc + p.text.length, 0) /
        sampleCount
      : 0;
  const isScannedLikely = avgChars < 30;

  const chunks = chunkPdfPages(pages, handle.toc);
  const cached: CachedPdfDoc = {
    id: handle.docId,
    title: handle.title,
    sourceUrl: handle.sourceUrl,
    totalPages: handle.totalPages,
    pages,
    chunks,
    toc: handle.toc,
    isScannedLikely,
    openedAt: Date.now(),
  };

  await savePdfDoc(cached);
  return cached;
}

export async function renderPdfPageToContainer(
  pdf: pdfjsLib.PDFDocumentProxy,
  pageNumber: number,
  scale: number,
  canvas: HTMLCanvasElement,
  textLayerDiv: HTMLDivElement
): Promise<{ width: number; height: number }> {
  const page = await pdf.getPage(pageNumber);
  const viewport = page.getViewport({ scale });
  const outputScale = window.devicePixelRatio || 1;

  canvas.width = Math.floor(viewport.width * outputScale);
  canvas.height = Math.floor(viewport.height * outputScale);
  canvas.style.width = `${Math.floor(viewport.width)}px`;
  canvas.style.height = `${Math.floor(viewport.height)}px`;

  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.setTransform(outputScale, 0, 0, outputScale, 0, 0);
    await page.render({ canvasContext: ctx, viewport }).promise;
  }

  textLayerDiv.innerHTML = '';
  textLayerDiv.style.width = `${Math.floor(viewport.width)}px`;
  textLayerDiv.style.height = `${Math.floor(viewport.height)}px`;
  textLayerDiv.style.setProperty('--scale-factor', String(scale));

  const textLayer = new pdfjsLib.TextLayer({
    textContentSource: page.streamTextContent(),
    container: textLayerDiv,
    viewport,
  });
  await textLayer.render();

  return { width: Math.floor(viewport.width), height: Math.floor(viewport.height) };
}
