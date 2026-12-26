import { useCallback, useEffect, useRef, useState } from 'react';
import {
  FileUp,
  ZoomIn,
  ZoomOut,
  List,
  BookOpen,
  AlertTriangle,
  Library,
  Sparkles,
  Loader2,
  Link2,
  Lightbulb,
  Minus,
  X,
  ArrowUpRight,
  Lock,
  Copy,
  Save,
  Check,
} from 'lucide-react';
import {
  indexPdfInBackground,
  openPdfFromBuffer,
  renderPdfPageToContainer,
  type LoadedPdfHandle,
} from './pdfEngine';
import { resolveChapterForPage } from '../lib/chunker';
import { ensureSource, listPdfDocs } from '../lib/db';
import { makeId, queuePendingAction, loadSettings, onSettingsChanged } from '../lib/settings';
import { applyThemeToDocument, watchSystemTheme } from '../lib/theme';
import type { CachedPdfDoc, PendingStudyAction, QuizDraft, ToolTraceEvent } from '../lib/types';
import { MarkdownView } from '../components/MarkdownView';

function PdfPageCanvas({
  pdf,
  pageNumber,
  scale,
  onVisible,
}: {
  pdf: LoadedPdfHandle['pdf'];
  pageNumber: number;
  scale: number;
  onVisible: (pageNumber: number) => void;
}) {
  const wrapperRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textRef = useRef<HTMLDivElement>(null);
  const [renderedKey, setRenderedKey] = useState('');
  const [size, setSize] = useState<{ w: number; h: number }>({
    w: Math.round(612 * scale),
    h: Math.round(792 * scale),
  });
  const [inView, setInView] = useState(pageNumber <= 3);

  useEffect(() => {
    const el = wrapperRef.current;
    if (!el) return;
    const obs = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            setInView(true);
            if (entry.intersectionRatio >= 0.4) {
              onVisible(pageNumber);
            }
          }
        }
      },
      { rootMargin: '400px 0px', threshold: [0.01, 0.4] }
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, [pageNumber, onVisible]);

  useEffect(() => {
    if (!inView || !canvasRef.current || !textRef.current) return;
    const key = `${pageNumber}@${scale.toFixed(2)}`;
    if (renderedKey === key) return;
    let cancelled = false;

    renderPdfPageToContainer(pdf, pageNumber, scale, canvasRef.current, textRef.current)
      .then((dim) => {
        if (!cancelled) {
          setSize({ w: dim.width, h: dim.height });
          setRenderedKey(key);
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [inView, pdf, pageNumber, scale, renderedKey]);

  return (
    <div
      id={`pdf-page-${pageNumber}`}
      ref={wrapperRef}
      data-page-number={pageNumber}
      className="pdf-page-container"
      style={{ width: size.w, height: size.h }}
    >
      <canvas ref={canvasRef} className="block" />
      <div ref={textRef} className="pdf-text-layer" />
      <div className="absolute bottom-2 right-3 text-[10px] font-mono text-zinc-400 pointer-events-none select-none">
        {pageNumber}
      </div>
    </div>
  );
}

interface PopoverState {
  top: number;
  left: number;
  text: string;
  pageNumber: number;
}

export function ViewerApp() {
  const [handle, setHandle] = useState<LoadedPdfHandle | null>(null);
  const [sourceId, setSourceId] = useState<string>('');
  const [scale, setScale] = useState(1.25);
  const [currentPage, setCurrentPage] = useState(1);
  const [pageInput, setPageInput] = useState('1');
  const [showToc, setShowToc] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [urlInput, setUrlInput] = useState('');
  const [indexProgress, setIndexProgress] = useState<{ done: number; total: number } | null>(null);
  const [isScanned, setIsScanned] = useState(false);
  const [recentDocs, setRecentDocs] = useState<CachedPdfDoc[]>([]);
  const [popover, setPopover] = useState<PopoverState | null>(null);
  const [askInput, setAskInput] = useState('');
  const [toast, setToast] = useState<string | null>(null);

  // Inline floating card <-> pill state (no forced sidebar jump!)
  const [cardMode, setCardMode] = useState<'hidden' | 'card' | 'pill' | 'idea'>('hidden');
  const [cardAction, setCardAction] = useState<'explain' | 'summarize' | 'ask'>('explain');
  const [cardExcerpt, setCardExcerpt] = useState('');
  const [cardPage, setCardPage] = useState(1);
  const [cardChapter, setCardChapter] = useState('');
  const [cardTurns, setCardTurns] = useState<{ role: 'user' | 'assistant'; content: string; traces?: ToolTraceEvent[] }[]>([]);
  const [cardQuizzes, setCardQuizzes] = useState<QuizDraft[]>([]);
  const [cardLoading, setCardLoading] = useState(false);
  const [cardError, setCardError] = useState('');
  const [cardSaved, setCardSaved] = useState(false);
  const [cardCopied, setCardCopied] = useState(false);
  const [cardFollowup, setCardFollowup] = useState('');
  const [cardHover, setCardHover] = useState(false);
  const [cardFocus, setCardFocus] = useState(false);
  const [ideaTitle, setIdeaTitle] = useState('');
  const [ideaBody, setIdeaBody] = useState('');

  const abortIndexRef = useRef(false);
  const collapseTimerRef = useRef<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (collapseTimerRef.current !== null) {
      window.clearTimeout(collapseTimerRef.current);
      collapseTimerRef.current = null;
    }
    if ((cardMode === 'card' || cardMode === 'idea') && !cardLoading && !cardHover && !cardFocus) {
      collapseTimerRef.current = window.setTimeout(() => {
        setCardMode('pill');
      }, 15_000);
    }
    return () => {
      if (collapseTimerRef.current !== null) window.clearTimeout(collapseTimerRef.current);
    };
  }, [cardMode, cardLoading, cardHover, cardFocus, cardTurns.length]);

  const refreshRecent = useCallback(async () => {
    setRecentDocs(await listPdfDocs());
  }, []);

  useEffect(() => {
    void refreshRecent();
    let activeTheme: 'system' | 'light' | 'dark' = 'system';
    void loadSettings().then((s) => {
      activeTheme = s.theme;
      applyThemeToDocument(s.theme);
    });
    const unsubSettings = onSettingsChanged((s) => {
      activeTheme = s.theme;
      applyThemeToDocument(s.theme);
    });
    const unsubSystem = watchSystemTheme(() => {
      if (activeTheme === 'system') applyThemeToDocument('system');
    });
    return () => {
      unsubSettings();
      unsubSystem();
    };
  }, [refreshRecent]);

  const loadBuffer = useCallback(
    async (buf: ArrayBuffer, title: string, sourceUrl: string) => {
      abortIndexRef.current = true;
      setError(null);
      setLoading(true);
      setPopover(null);
      try {
        const opened = await openPdfFromBuffer(buf, title, sourceUrl);
        abortIndexRef.current = false;
        setHandle(opened);
        setCurrentPage(1);
        setPageInput('1');
        setIsScanned(Boolean(opened.cached?.isScannedLikely));
        document.title = `${opened.title} — Sidenote PDF Reader`;

        const src = await ensureSource({
          id: `pdf-${opened.docId}`,
          title: opened.title,
          url: opened.sourceUrl,
          kind: 'pdf',
          totalPages: opened.totalPages,
          fingerprint: opened.docId,
        });
        setSourceId(src.id);

        setIndexProgress({ done: 0, total: opened.totalPages });
        void indexPdfInBackground(
          opened,
          (done, total) => setIndexProgress({ done, total }),
          () => abortIndexRef.current
        ).then((cached) => {
          if (cached) {
            setIsScanned(cached.isScannedLikely);
            setHandle((prev) => (prev && prev.docId === opened.docId ? { ...prev, cached } : prev));
            void refreshRecent();
          }
        });
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
      }
    },
    [refreshRecent]
  );

  // Auto-load ?url= param (from context menu "Open link in Study PDF Reader")
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const pdfUrl = params.get('url');
    if (pdfUrl) {
      setUrlInput(pdfUrl);
      fetch(pdfUrl)
        .then((res) => {
          if (!res.ok) throw new Error(`Failed to fetch PDF (${res.status})`);
          return res.arrayBuffer();
        })
        .then((buf) => {
          const name = pdfUrl.split('/').pop()?.split('?')[0] || 'Document.pdf';
          return loadBuffer(buf, decodeURIComponent(name), pdfUrl);
        })
        .catch((err) => setError(err instanceof Error ? err.message : String(err)));
    }
  }, [loadBuffer]);

  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    const buf = await file.arrayBuffer();
    await loadBuffer(buf, file.name, `pdf://${file.name}`);
  };

  const handleUrlSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const target = urlInput.trim();
    if (!target) return;
    setError(null);
    setLoading(true);
    try {
      const res = await fetch(target);
      if (!res.ok) throw new Error(`Fetch failed (${res.status})`);
      const buf = await res.arrayBuffer();
      const name = target.split('/').pop()?.split('?')[0] || 'Document.pdf';
      await loadBuffer(buf, decodeURIComponent(name), target);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setLoading(false);
    }
  };

  const jumpToPage = (p: number) => {
    if (!handle) return;
    const clamped = Math.max(1, Math.min(handle.totalPages, p));
    setCurrentPage(clamped);
    setPageInput(String(clamped));
    const el = document.getElementById(`pdf-page-${clamped}`);
    el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  // Selection popover on PDF.js text layer
  const handleMouseUp = () => {
    if (!handle) return;
    setTimeout(() => {
      const sel = window.getSelection();
      const text = (sel?.toString() || '').trim();
      if (!sel || text.length < 10 || sel.rangeCount === 0) {
        setPopover(null);
        return;
      }
      const range = sel.getRangeAt(0);
      const containerEl =
        range.startContainer.nodeType === Node.TEXT_NODE
          ? range.startContainer.parentElement
          : (range.startContainer as Element);
      const pageWrap = containerEl?.closest?.('[data-page-number]') as HTMLElement | null;
      const pageNum = Number(pageWrap?.dataset.pageNumber || currentPage);
      const rect = range.getBoundingClientRect();
      setPopover({
        top: Math.max(60, Math.min(window.innerHeight - 120, rect.top - 96)),
        left: Math.max(12, Math.min(window.innerWidth - 310, rect.left)),
        text,
        pageNumber: pageNum,
      });
    }, 15);
  };

  const runInlinePdfAction = async (
    action: 'explain' | 'summarize' | 'ask',
    question?: string,
    fromFollowup = false
  ) => {
    if (!handle) return;
    const excerpt = fromFollowup ? cardExcerpt : popover?.text || cardExcerpt;
    const pageNum = fromFollowup ? cardPage : popover?.pageNumber || cardPage;
    if (!excerpt) return;

    const chapter = resolveChapterForPage(pageNum, handle.toc);
    const pageObj = handle.cached?.pages.find((p) => p.pageNumber === pageNum);

    setPopover(null);
    setAskInput('');
    setCardAction(action);
    setCardExcerpt(excerpt);
    setCardPage(pageNum);
    setCardChapter(chapter);
    setCardError('');
    setCardSaved(false);
    setCardMode('card');
    setCardLoading(true);

    const nextTurns =
      fromFollowup && question
        ? [...cardTurns, { role: 'user' as const, content: question }]
        : action === 'ask' && question
          ? [{ role: 'user' as const, content: question }]
          : [];
    setCardTurns(nextTurns);
    if (!fromFollowup) setCardQuizzes([]);

    try {
      const res = (await chrome.runtime.sendMessage({
        type: 'INLINE_STUDY_ACTION',
        payload: {
          action,
          title: handle.title,
          url: handle.sourceUrl,
          chapterOrPage: chapter,
          selectedText: excerpt,
          surroundingContext: pageObj?.text.slice(0, 1800) || excerpt,
          anchorIndex: pageNum - 1,
          question,
          history: nextTurns.slice(-6).map((t) => ({ role: t.role, content: t.content })),
        },
      })) as
        | { ok: boolean; answer?: string; traces?: ToolTraceEvent[]; quizDrafts?: QuizDraft[]; error?: string }
        | undefined;
      if (!res?.ok) {
        setCardError(res?.error || 'Could not generate answer.');
      } else {
        setCardTurns([...nextTurns, { role: 'assistant', content: res.answer || '', traces: res.traces }]);
        if (res.quizDrafts?.length) setCardQuizzes(res.quizDrafts);
      }
    } catch (err) {
      setCardError(err instanceof Error ? err.message : String(err));
    } finally {
      setCardLoading(false);
    }
  };

  const openCardInSidePanel = async () => {
    if (!handle || !cardExcerpt) return;
    const pageObj = handle.cached?.pages.find((p) => p.pageNumber === cardPage);
    const pending: PendingStudyAction = {
      id: makeId('act'),
      sourceType: 'pdf',
      sourceId,
      title: handle.title,
      url: handle.sourceUrl,
      chapterOrPage: cardChapter || `p. ${cardPage}`,
      selectedText: cardExcerpt,
      surroundingContext: pageObj?.text.slice(0, 1800) || cardExcerpt,
      anchorIndex: cardPage - 1,
      pageNumber: cardPage,
      action: cardAction,
      createdAt: Date.now(),
    };
    await queuePendingAction(pending);
    chrome.runtime.sendMessage({ type: 'OPEN_SIDE_PANEL' }, (res) => {
      if (!res?.ok) {
        setToast('Queued — click the Sidenote toolbar icon.');
        setTimeout(() => setToast(null), 2600);
      }
    });
  };

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    const file = e.dataTransfer.files?.[0];
    if (file) void handleFile(file);
  };

  return (
    <div
      className="h-screen flex flex-col bg-[#ECE8E1]"
      onDragOver={(e) => e.preventDefault()}
      onDrop={onDrop}
    >
      {/* Top Toolbar */}
      <header className="h-12 shrink-0 bg-white border-b border-zinc-200 px-3 flex items-center justify-between gap-3 shadow-sm z-20">
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-7 h-7 rounded-lg bg-accent text-white flex items-center justify-center shrink-0">
            <BookOpen className="w-4 h-4" />
          </div>
          {handle ? (
            <>
              <button
                type="button"
                onClick={() => setShowToc((v) => !v)}
                title="Toggle Table of Contents"
                className="p-1.5 rounded-md hover:bg-zinc-100 text-zinc-600"
              >
                <List className="w-4 h-4" />
              </button>
              <span className="text-sm font-semibold text-ink truncate max-w-[260px]">
                {handle.title}
              </span>
              {indexProgress && (
                <span className="hidden sm:inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] bg-accent-muted text-accent border border-accent/20">
                  {indexProgress.done < indexProgress.total ? (
                    <>
                      <Loader2 className="w-3 h-3 animate-spin" />
                      Indexing {indexProgress.done}/{indexProgress.total}
                    </>
                  ) : (
                    `Indexed ${indexProgress.total} pp`
                  )}
                </span>
              )}
            </>
          ) : (
            <span className="text-sm font-semibold text-ink">Sidenote PDF Reader</span>
          )}
        </div>

        {handle && (
          <div className="flex items-center gap-2">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                jumpToPage(Number(pageInput) || 1);
              }}
              className="flex items-center gap-1 text-xs"
            >
              <input
                value={pageInput}
                onChange={(e) => setPageInput(e.target.value)}
                className="w-12 text-center rounded border border-zinc-300 py-0.5 text-xs focus:border-accent focus:outline-none"
              />
              <span className="text-zinc-500">/ {handle.totalPages}</span>
            </form>
            <div className="h-4 w-px bg-zinc-200" />
            <button
              type="button"
              onClick={() => setScale((s) => Math.max(0.75, Number((s - 0.15).toFixed(2))))}
              className="p-1 rounded hover:bg-zinc-100 text-zinc-600"
              title="Zoom out"
            >
              <ZoomOut className="w-4 h-4" />
            </button>
            <span className="text-[11px] font-mono text-zinc-600 w-10 text-center">
              {Math.round(scale * 100)}%
            </span>
            <button
              type="button"
              onClick={() => setScale((s) => Math.min(2.2, Number((s + 0.15).toFixed(2))))}
              className="p-1 rounded hover:bg-zinc-100 text-zinc-600"
              title="Zoom in"
            >
              <ZoomIn className="w-4 h-4" />
            </button>
          </div>
        )}

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-accent hover:bg-accent-hover text-white text-xs font-medium"
          >
            <FileUp className="w-3.5 h-3.5" />
            Open PDF
          </button>
          <button
            type="button"
            onClick={() => chrome.runtime.sendMessage({ type: 'OPEN_LIBRARY' })}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-zinc-300 bg-white hover:bg-zinc-50 text-xs font-medium text-zinc-700"
          >
            <Library className="w-3.5 h-3.5" />
            Library
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="application/pdf"
            className="hidden"
            onChange={(e) => void handleFile(e.target.files?.[0])}
          />
        </div>
      </header>

      {isScanned && (
        <div className="bg-amber-50 border-b border-amber-200 px-4 py-2 text-xs text-amber-900 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>
            This looks like a scanned / image-only PDF (minimal embedded text). Text selection and
            backward search require an OCR&apos;d PDF.
          </span>
        </div>
      )}

      {error && (
        <div className="bg-rose-50 border-b border-rose-200 px-4 py-2 text-xs text-rose-800">
          {error}
        </div>
      )}

      {toast && (
        <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-50 bg-ink text-white text-xs px-3.5 py-2 rounded-lg shadow-lg">
          {toast}
        </div>
      )}

      {/* Main Content */}
      <div className="flex-1 flex min-h-0">
        {!handle ? (
          <div className="flex-1 flex items-center justify-center p-6">
            <div className="w-full max-w-lg rounded-2xl bg-white border border-zinc-200 shadow-sm p-8 text-center space-y-5">
              <div className="w-12 h-12 mx-auto rounded-2xl bg-accent-muted text-accent flex items-center justify-center">
                <BookOpen className="w-6 h-6" />
              </div>
              <div>
                <h1 className="text-lg font-semibold text-ink">Open a Book or Paper PDF</h1>
                <p className="text-xs text-zinc-500 mt-1">
                  Bundled local PDF.js reader — zero CDNs, instant highlight-to-ask popovers,
                  progressive background indexing, and full-book backward search.
                </p>
              </div>

              <button
                type="button"
                disabled={loading}
                onClick={() => fileInputRef.current?.click()}
                className="w-full border-2 border-dashed border-accent/40 hover:border-accent bg-accent-muted/50 rounded-xl py-7 px-4 transition-colors"
              >
                {loading ? (
                  <div className="flex items-center justify-center gap-2 text-sm text-accent font-medium">
                    <Loader2 className="w-4 h-4 animate-spin" /> Loading PDF…
                  </div>
                ) : (
                  <div className="space-y-1">
                    <p className="text-sm font-semibold text-accent">
                      Drop a local PDF here or click to browse
                    </p>
                    <p className="text-[11px] text-zinc-500">
                      Runs 100% locally in Brave — no file:// permission hacks required
                    </p>
                  </div>
                )}
              </button>

              <form onSubmit={handleUrlSubmit} className="flex gap-2">
                <div className="relative flex-1">
                  <Link2 className="w-3.5 h-3.5 text-zinc-400 absolute left-2.5 top-2.5" />
                  <input
                    value={urlInput}
                    onChange={(e) => setUrlInput(e.target.value)}
                    placeholder="Or paste an https:// PDF URL (e.g. arxiv.org/pdf/…)"
                    className="w-full pl-8 pr-3 py-2 rounded-lg border border-zinc-300 text-xs focus:border-accent focus:outline-none"
                  />
                </div>
                <button
                  type="submit"
                  disabled={loading}
                  className="px-3.5 py-2 rounded-lg bg-ink text-white text-xs font-medium hover:bg-zinc-800 disabled:opacity-50"
                >
                  Load
                </button>
              </form>

              {recentDocs.length > 0 && (
                <div className="text-left pt-2 border-t border-zinc-100">
                  <p className="text-[11px] font-semibold text-zinc-500 uppercase tracking-wide mb-2">
                    Recently Indexed Books (re-open file to read)
                  </p>
                  <div className="space-y-1 max-h-36 overflow-y-auto">
                    {recentDocs.map((d) => (
                      <div
                        key={d.id}
                        className="flex items-center justify-between text-xs px-2.5 py-1.5 rounded-lg bg-zinc-50 text-zinc-700"
                      >
                        <span className="truncate">{d.title}</span>
                        <span className="text-[11px] text-zinc-400 shrink-0 ml-2">
                          {d.totalPages} pp cached
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        ) : (
          <>
            {showToc && (
              <aside className="w-64 shrink-0 bg-white border-r border-zinc-200 overflow-y-auto p-3 hidden md:block">
                <h2 className="text-[11px] font-semibold uppercase tracking-wide text-zinc-500 mb-2">
                  Contents
                </h2>
                {handle.toc.length === 0 ? (
                  <p className="text-xs text-zinc-400">No embedded table of contents.</p>
                ) : (
                  <nav className="space-y-0.5">
                    {handle.toc.map((entry, idx) => (
                      <button
                        key={`${entry.title}-${idx}`}
                        type="button"
                        onClick={() => jumpToPage(entry.pageNumber)}
                        className={`w-full text-left flex items-baseline justify-between gap-2 px-2 py-1.5 rounded-md text-xs transition-colors ${
                          currentPage >= entry.pageNumber &&
                          (idx === handle.toc.length - 1 ||
                            currentPage < handle.toc[idx + 1].pageNumber)
                            ? 'bg-accent-muted text-accent font-medium'
                            : 'text-zinc-700 hover:bg-zinc-100'
                        }`}
                      >
                        <span className="truncate">{entry.title}</span>
                        <span className="text-[10px] font-mono text-zinc-400 shrink-0">
                          {entry.pageNumber}
                        </span>
                      </button>
                    ))}
                  </nav>
                )}
              </aside>
            )}

            <main
              className="flex-1 overflow-y-auto px-4 py-6"
              onMouseUp={handleMouseUp}
            >
              {Array.from({ length: handle.totalPages }, (_, i) => i + 1).map((p) => (
                <PdfPageCanvas
                  key={`${handle.docId}-${p}`}
                  pdf={handle.pdf}
                  pageNumber={p}
                  scale={scale}
                  onVisible={(vis) => {
                    setCurrentPage(vis);
                    setPageInput(String(vis));
                  }}
                />
              ))}
            </main>
          </>
        )}
      </div>

      {/* Native PDF Highlight-to-Ask Action Bar */}
      {popover && (
        <div
          style={{ top: popover.top, left: popover.left }}
          className="fixed z-50 bg-white border border-stone-300 rounded-xl shadow-2xl p-2 min-w-[260px] max-w-[300px] space-y-1.5"
        >
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => void runInlinePdfAction('explain')}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-accent hover:bg-accent-hover text-white text-xs font-semibold"
            >
              <Sparkles className="w-3 h-3" /> Explain
            </button>
            <button
              type="button"
              onClick={() => void runInlinePdfAction('summarize')}
              className="px-2.5 py-1 rounded-lg border border-stone-200 bg-paper hover:bg-accent-muted hover:border-accent text-xs font-medium text-ink"
            >
              Summarize
            </button>
            <button
              type="button"
              onClick={() => {
                setCardExcerpt(popover.text);
                setCardPage(popover.pageNumber);
                setCardChapter(handle ? resolveChapterForPage(popover.pageNumber, handle.toc) : `p. ${popover.pageNumber}`);
                setIdeaTitle('');
                setIdeaBody('');
                setPopover(null);
                setCardMode('idea');
              }}
              className="p-1.5 rounded-lg border border-amber-300 bg-warm-soft/80 hover:bg-warm-soft text-warm"
              title="Capture as Idea"
            >
              <Lightbulb className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setPopover(null)}
              className="ml-auto p-1 rounded hover:bg-stone-100 text-slate-500"
              aria-label="Close"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!askInput.trim()) return;
              void runInlinePdfAction('ask', askInput.trim());
            }}
            className="flex gap-1"
          >
            <input
              autoFocus
              value={askInput}
              onChange={(e) => setAskInput(e.target.value)}
              placeholder={`Ask about p. ${popover.pageNumber}…`}
              className="flex-1 rounded-lg border border-stone-300 px-2 py-1 text-xs focus:border-accent focus:outline-none"
            />
            <button
              type="submit"
              className="px-2.5 py-1 rounded-lg bg-ink text-white text-xs font-medium hover:bg-zinc-800"
            >
              Ask
            </button>
          </form>
        </div>
      )}

      {/* Inline Floating Answer / Idea Card (stays open, auto-collapses to pill after 15s idle) */}
      {(cardMode === 'card' || cardMode === 'idea') && (
        <div
          onMouseEnter={() => setCardHover(true)}
          onMouseLeave={() => setCardHover(false)}
          onFocus={() => setCardFocus(true)}
          onBlur={() => setCardFocus(false)}
          className="fixed bottom-5 right-5 z-50 w-[370px] max-w-[calc(100vw-24px)] max-h-[460px] flex flex-col rounded-xl bg-paper border border-stone-300 shadow-2xl overflow-hidden"
        >
          <div className="bg-white border-b border-stone-200 px-3 py-2 flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-accent">
              {cardMode === 'idea'
                ? 'Quick Idea'
                : cardAction === 'explain'
                  ? 'Explain'
                  : cardAction === 'summarize'
                    ? 'Summary'
                    : 'Q&A'}{' '}
              <span className="text-slate-500 font-normal">· p. {cardPage}</span>
            </span>
            <div className="flex items-center gap-0.5">
              {cardMode === 'card' && (
                <button
                  type="button"
                  onClick={() => void openCardInSidePanel()}
                  title="Open in Side Panel"
                  className="p-1 rounded hover:bg-stone-100 text-slate-600"
                >
                  <ArrowUpRight className="w-3.5 h-3.5" />
                </button>
              )}
              <button
                type="button"
                onClick={() => setCardMode('pill')}
                title="Minimize to pill"
                className="p-1 rounded hover:bg-stone-100 text-slate-600"
              >
                <Minus className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setCardMode('hidden')}
                title="Close"
                className="p-1 rounded hover:bg-stone-100 text-slate-600"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {cardMode === 'idea' ? (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!ideaTitle.trim() && !ideaBody.trim()) return;
                await chrome.runtime.sendMessage({
                  type: 'INLINE_SAVE_IDEA',
                  payload: {
                    title: ideaTitle.trim() || ideaBody.trim().slice(0, 60),
                    body: ideaBody.trim() || ideaTitle.trim(),
                    tags: ['pdf'],
                    sourceTitle: handle?.title,
                    chapterOrPage: cardChapter,
                    linkedExcerpt: cardExcerpt.slice(0, 320),
                    status: 'revisit',
                    revisitAt: Date.now() + 7 * 86_400_000,
                  },
                });
                setToast('Idea saved to Library → Ideas');
                setTimeout(() => setToast(null), 2200);
                setCardMode('pill');
              }}
              className="p-3 space-y-2 text-xs"
            >
              {cardExcerpt && (
                <p className="font-serif text-[11px] text-slate-600 bg-accent-muted/70 border-l-2 border-accent pl-2 py-1 line-clamp-2">
                  {cardExcerpt}
                </p>
              )}
              <input
                value={ideaTitle}
                onChange={(e) => setIdeaTitle(e.target.value)}
                placeholder="Headline (optional)"
                className="w-full rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 focus:border-accent focus:outline-none"
              />
              <textarea
                rows={3}
                value={ideaBody}
                onChange={(e) => setIdeaBody(e.target.value)}
                placeholder="Capture your thought…"
                className="w-full rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 focus:border-accent focus:outline-none"
              />
              <div className="flex justify-end">
                <button
                  type="submit"
                  className="px-3 py-1.5 rounded-lg bg-accent hover:bg-accent-hover text-white font-semibold"
                >
                  Save Idea
                </button>
              </div>
            </form>
          ) : (
            <>
              <div className="flex-1 overflow-y-auto p-3 space-y-2 text-xs">
                {cardExcerpt && (
                  <p className="font-serif text-[11px] text-slate-600 bg-accent-muted/70 border-l-2 border-accent pl-2 py-1 line-clamp-2">
                    {cardExcerpt}
                  </p>
                )}
                {cardTurns.map((t, i) =>
                  t.role === 'user' ? (
                    <div key={i} className="ml-8 rounded-lg bg-ink text-white px-2.5 py-1.5">
                      {t.content}
                    </div>
                  ) : (
                    <div key={i} className="rounded-lg bg-white border border-stone-200 p-2.5">
                      <MarkdownView content={t.content} />
                    </div>
                  )
                )}
                {cardLoading && (
                  <div className="flex items-center gap-2 text-slate-600 py-2">
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-accent" /> Thinking…
                  </div>
                )}
                {cardError && (
                  <div className="rounded-lg bg-rose-50 border border-rose-200 p-2 text-rose-800">
                    {cardError}
                  </div>
                )}
                {cardQuizzes.filter((q) => q.kept).length > 0 && !cardLoading && (
                  <div className="flex items-center gap-1.5 border-t border-stone-200 pt-2 text-[11px] font-medium text-slate-600">
                    <Lock className="w-3 h-3" />
                    {cardQuizzes.filter((q) => q.kept).length} question(s) saved for review
                  </div>
                )}
              </div>
              <div className="bg-white border-t border-stone-200 p-2.5 space-y-2">
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!cardFollowup.trim() || cardLoading) return;
                    const q = cardFollowup.trim();
                    setCardFollowup('');
                    void runInlinePdfAction('ask', q, true);
                  }}
                  className="flex gap-1.5"
                >
                  <input
                    value={cardFollowup}
                    onChange={(e) => setCardFollowup(e.target.value)}
                    placeholder="Ask follow-up…"
                    className="flex-1 rounded-lg border border-stone-300 px-2.5 py-1 text-xs focus:border-accent focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={cardLoading}
                    className="px-2.5 py-1 rounded-lg bg-accent text-white text-xs font-semibold disabled:opacity-50"
                  >
                    Ask
                  </button>
                </form>
                <div className="flex items-center justify-between text-[11px]">
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      disabled={cardSaved || !cardTurns.some((t) => t.role === 'assistant')}
                      onClick={async () => {
                        const last = [...cardTurns].reverse().find((t) => t.role === 'assistant');
                        if (!last || !handle) return;
                        await chrome.runtime.sendMessage({
                          type: 'INLINE_SAVE_NOTE',
                          payload: {
                            sourceId,
                            title: handle.title,
                            url: handle.sourceUrl,
                            chapterOrPage: cardChapter,
                            selectedText: cardExcerpt,
                            aiResponse: last.content,
                            actionType: cardAction === 'ask' ? 'qa' : cardAction,
                            quizDrafts: cardQuizzes,
                          },
                        });
                        setCardSaved(true);
                      }}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded border border-stone-300 bg-paper hover:bg-accent-muted text-ink font-medium disabled:opacity-50"
                    >
                      {cardSaved ? <Check className="w-3 h-3 text-accent" /> : <Save className="w-3 h-3" />}
                      {cardSaved ? 'Saved' : 'Save'}
                    </button>
                    <button
                      type="button"
                      disabled={!cardTurns.some((t) => t.role === 'assistant')}
                      onClick={async () => {
                        const last = [...cardTurns].reverse().find((t) => t.role === 'assistant');
                        if (!last) return;
                        await navigator.clipboard.writeText(last.content).catch(() => {});
                        setCardCopied(true);
                        setTimeout(() => setCardCopied(false), 1400);
                      }}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded border border-stone-300 bg-paper hover:bg-stone-100 text-ink font-medium disabled:opacity-50"
                    >
                      {cardCopied ? <Check className="w-3 h-3 text-accent" /> : <Copy className="w-3 h-3" />}
                      {cardCopied ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                  <span className="text-slate-500">Auto-pills when idle</span>
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* Minimized Floating Pill */}
      {cardMode === 'pill' && (
        <button
          type="button"
          onClick={() => setCardMode(cardTurns.length > 0 || cardError ? 'card' : 'idea')}
          className="fixed bottom-5 right-5 z-50 inline-flex items-center gap-2 rounded-full bg-accent hover:bg-accent-hover text-white px-4 py-2 text-xs font-semibold shadow-xl transition-transform hover:-translate-y-0.5"
        >
          <Sparkles className="w-3.5 h-3.5" />
          <span>{cardLoading ? 'Thinking…' : `Study Note · p. ${cardPage}`}</span>
        </button>
      )}
    </div>
  );
}
