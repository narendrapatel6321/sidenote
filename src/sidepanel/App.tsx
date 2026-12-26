import { useCallback, useEffect, useRef, useState } from 'react';
import {
  BookOpen,
  Brain,
  Copy,
  FileText,
  Lightbulb,
  Loader2,
  RotateCcw,
  Save,
  Send,
  Square,
  AlertTriangle,
  BookmarkCheck,
  Check,
  RefreshCw,
  X,
  Sun,
  Moon,
  Monitor,
  SlidersHorizontal,
  ChevronDown,
  ChevronRight,
  ArrowLeft,
  ExternalLink,
  Trash2,
  Clock,
} from 'lucide-react';
import {
  applyThemeToDocument,
  nextThemeMode,
  themeLabel,
  watchSystemTheme,
} from '../lib/theme';
import {
  ensureSource,
  getDocMemory,
  getPdfDoc,
  searchPersonalNotes,
  upsertDocMemory,
  upsertIdea,
  upsertQuizQuestion,
  upsertSavedItem,
} from '../lib/db';
import {
  clearPendingAction,
  consumePendingAction,
  createDefaultSettings,
  getActiveProfile,
  incrementUnsynced,
  loadSettings,
  makeId,
  onSettingsChanged,
  patchSettings,
  PENDING_ACTION_KEY,
} from '../lib/settings';
import { runAgentLoop } from '../lib/agentLoop';
import { chatCompletion, extractJsonFromText, RateLimitError, streamChat, type ChatMessage } from '../lib/llm';
import {
  buildAgentSystemPrompt,
  buildCopyablePrompt,
  buildDeepQuizPrompt,
  buildExplainPrompt,
  buildMemoryUpdatePrompt,
  buildSummarizePrompt,
  parseDeepQuizResponse,
} from '../lib/prompts';
import { searchChunksBM25 } from '../lib/search';
import type { DocumentProvider } from '../lib/tools';
import {
  clearRecentHistory,
  formatRelativeTime,
  isHttpUrl,
  loadRecentHistory,
  markHistorySaved,
  onRecentHistoryChanged,
  removeRecentHistory,
  upsertRecentHistory,
} from '../lib/history';
import type {
  DocumentContextSnapshot,
  DocumentMemory,
  ExtensionSettings,
  IdeaNote,
  PendingStudyAction,
  QuizDraft,
  RecentHistoryEntry,
  RetrievalMode,
  ToolTraceEvent,
} from '../lib/types';
import { MarkdownView } from '../components/MarkdownView';
import { ToolTrace } from '../components/ToolTrace';
import { QuizDraftCard } from '../components/QuizDraftCard';
import { MemoryDrawer } from '../components/MemoryDrawer';
import { IdeaCaptureModal } from '../components/IdeaCaptureModal';
import { SyncStatusButton } from '../components/SyncStatusButton';

interface Turn {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  traces?: ToolTraceEvent[];
  actionType?: 'explain' | 'summarize' | 'qa';
  excerpt?: string;
}

export function SidePanelApp() {
  const [settings, setSettings] = useState<ExtensionSettings>(createDefaultSettings);
  const [context, setContext] = useState<DocumentContextSnapshot>({
    sourceType: 'manual',
    title: 'Active Reading',
    url: '',
    chapterOrPage: '',
    selectedText: '',
    surroundingContext: '',
    anchorIndex: 0,
    totalLength: 0,
  });
  const [activeSourceId, setActiveSourceId] = useState('');
  const [memory, setMemory] = useState<DocumentMemory | null>(null);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [quizDrafts, setQuizDrafts] = useState<QuizDraft[]>([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [quizLoading, setQuizLoading] = useState(false);
  const [showOptions, setShowOptions] = useState(false);
  const [showSaveDrawer, setShowSaveDrawer] = useState(false);
  const [showMemory, setShowMemory] = useState(false);
  const [showIdeaModal, setShowIdeaModal] = useState(false);
  const [ideaPrefillExcerpt, setIdeaPrefillExcerpt] = useState<string | undefined>(undefined);
  const [myNote, setMyNote] = useState('');
  const [tagsRaw, setTagsRaw] = useState('');
  const [rateLimitInfo, setRateLimitInfo] = useState<{ profileName: string; retryAfter: number } | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [history, setHistory] = useState<RecentHistoryEntry[]>([]);
  const [previewEntryId, setPreviewEntryId] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const passageRef = useRef<HTMLTextAreaElement>(null);
  const clearEpochRef = useRef(0);
  const activeHistoryIdRef = useRef<string | undefined>(undefined);

  const previewEntry = previewEntryId
    ? history.find((e) => e.id === previewEntryId) ?? null
    : null;

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((prev) => (prev === msg ? null : prev)), 2400);
  }, []);

  useEffect(() => {
    void loadSettings().then(setSettings);
    return onSettingsChanged(setSettings);
  }, []);

  useEffect(() => {
    void loadRecentHistory().then(setHistory);
    return onRecentHistoryChanged(setHistory);
  }, []);

  useEffect(() => {
    applyThemeToDocument(settings.theme);
    if (settings.theme !== 'system') return;
    return watchSystemTheme(() => applyThemeToDocument('system'));
  }, [settings.theme]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [turns, quizDrafts, loading]);

  const syncMemoryForSource = useCallback(async (ctx: DocumentContextSnapshot) => {
    if (!ctx.url && !ctx.sourceId) return;
    const src = await ensureSource({
      id: ctx.sourceId,
      title: ctx.title || 'Untitled Source',
      url: ctx.url || `manual://${ctx.title || 'note'}`,
      kind: ctx.sourceType === 'pdf' ? 'pdf' : 'article',
    });
    setActiveSourceId(src.id);
    setMemory(await getDocMemory(src.id));
  }, []);

  const grabActiveTabContext = useCallback(
    async (manualTrigger = false): Promise<DocumentContextSnapshot | null> => {
      const epochAtStart = clearEpochRef.current;
      if (typeof chrome === 'undefined' || !chrome.tabs?.query) return null;
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab?.id) {
        if (manualTrigger) showToast('No active tab detected.');
        return null;
      }

      const url = tab.url || '';
      const viewerBase = chrome.runtime.getURL('viewer.html');
      if (url.startsWith(viewerBase)) {
        const snap: DocumentContextSnapshot = {
          sourceType: 'pdf',
          title: tab.title?.replace(/\s*—\s*Sidenote PDF Reader$/, '') || 'PDF Book',
          url,
          chapterOrPage: context.chapterOrPage || 'p. 1',
          selectedText: context.selectedText,
          surroundingContext: context.surroundingContext,
          anchorIndex: context.anchorIndex,
          pageNumber: context.pageNumber,
          totalLength: context.totalLength,
          tabId: tab.id,
        };
        setContext(snap);
        return snap;
      }

      if (
        url.startsWith('chrome://') ||
        url.startsWith('brave://') ||
        url.startsWith('chrome-extension://') ||
        url.startsWith('https://chromewebstore.google.com')
      ) {
        setContext((prev) => ({
          ...prev,
          sourceType: 'manual',
          title: tab.title || 'Protected Page',
          url,
          tabId: tab.id,
        }));
        if (manualTrigger) {
          showToast('Browser-protected page — paste text manually.');
        }
        return null;
      }

      // 1. Try talking to content.js directly
      let res: Omit<DocumentContextSnapshot, 'tabId'> | undefined;
      try {
        res = (await chrome.tabs.sendMessage(tab.id, {
          type: 'GET_PAGE_CONTEXT',
        })) as Omit<DocumentContextSnapshot, 'tabId'> | undefined;
      } catch {
        // Content script wasn't injected yet (e.g. tab was open before reload/install).
        // Inject it on demand and retry immediately.
        try {
          await chrome.scripting.executeScript({
            target: { tabId: tab.id },
            files: ['content.js'],
          });
          await new Promise((r) => setTimeout(r, 80));
          res = (await chrome.tabs.sendMessage(tab.id, {
            type: 'GET_PAGE_CONTEXT',
          })) as Omit<DocumentContextSnapshot, 'tabId'> | undefined;
        } catch {
          res = undefined;
        }
      }

      // 2. If content.js failed or returned empty selection, probe ALL frames & Shadow DOMs directly
      let fallbackSelected = '';
      let fallbackHeading = '';
      let fallbackTitle = tab.title || 'Webpage';
      let fallbackUrl = url;
      if (!res || !res.selectedText) {
        try {
          const results = await chrome.scripting.executeScript({
            target: { tabId: tab.id, allFrames: true },
            func: () => {
              const findSelection = (root: Document | ShadowRoot): string => {
                const anyRoot = root as ShadowRoot & { getSelection?: () => Selection | null };
                const s = anyRoot.getSelection?.()?.toString().trim();
                if (s) return s;
                const els = root.querySelectorAll('*');
                for (let i = 0; i < els.length; i++) {
                  const sr = (els[i] as HTMLElement).shadowRoot;
                  if (sr) {
                    const hit = findSelection(sr);
                    if (hit) return hit;
                  }
                }
                return '';
              };
              const text = (window.getSelection()?.toString() || findSelection(document)).trim();
              let heading = '';
              const sel = window.getSelection();
              if (sel && sel.rangeCount > 0) {
                let node: Node | null = sel.getRangeAt(0).startContainer;
                if (node.nodeType === Node.TEXT_NODE) node = node.parentElement;
                let el = node as Element | null;
                while (el && !heading) {
                  let sib = el.previousElementSibling;
                  while (sib) {
                    if (/^H[1-3]$/.test(sib.tagName) && sib.textContent?.trim()) {
                      heading = sib.textContent.trim().slice(0, 80);
                      break;
                    }
                    sib = sib.previousElementSibling;
                  }
                  el = el.parentElement;
                }
              }
              return {
                text,
                heading,
                title: document.title || '',
                href: location.href || '',
              };
            },
          });
          const best = results
            .map((r) => r.result)
            .find((r) => r && r.text && r.text.length > 0);
          const top = results[0]?.result;
          if (top?.title) fallbackTitle = top.title;
          if (top?.href) fallbackUrl = top.href;
          if (best) {
            fallbackSelected = best.text;
            fallbackHeading = best.heading;
          }
        } catch {
          // ignore frame access errors
        }
      }

      if (res || fallbackSelected) {
        if (!manualTrigger && clearEpochRef.current !== epochAtStart) return null;
        const snap: DocumentContextSnapshot = {
          sourceType: 'web',
          title: res?.title || fallbackTitle,
          url: res?.url || fallbackUrl,
          chapterOrPage: res?.chapterOrPage || fallbackHeading || 'Article',
          selectedText: res?.selectedText || fallbackSelected,
          surroundingContext:
            res?.surroundingContext || res?.selectedText || fallbackSelected,
          anchorIndex: res?.anchorIndex ?? 0,
          totalLength: res?.totalLength ?? fallbackSelected.length,
          tabId: tab.id,
        };
        setContext(snap);
        await syncMemoryForSource(snap);
        if (manualTrigger) {
          if (snap.selectedText) {
            showToast(
              `Grabbed ${snap.selectedText.length} chars from ${snap.title.slice(0, 28)}`
            );
          } else {
            showToast('No text selected — highlight text on the page first.');
          }
        }
        return snap;
      }

      setContext((prev) => ({
        ...prev,
        sourceType: 'manual',
        title: fallbackTitle,
        url: fallbackUrl,
        tabId: tab.id,
      }));
      if (manualTrigger) {
        showToast('Could not read this page — check site access in brave://extensions.');
      }
      return null;
    },
    [
      context.anchorIndex,
      context.chapterOrPage,
      context.pageNumber,
      context.selectedText,
      context.surroundingContext,
      context.totalLength,
      showToast,
      syncMemoryForSource,
    ]
  );

  const buildDocProvider = useCallback(
    (snap: DocumentContextSnapshot, currentSourceId: string): DocumentProvider => {
      const pdfDocId =
        snap.sourceType === 'pdf' && (snap.sourceId || currentSourceId)
          ? (snap.sourceId || currentSourceId).replace(/^pdf-/, '')
          : '';

      return {
        getPreviousContext: async (units) => {
          if (snap.sourceType === 'pdf' && pdfDocId) {
            const doc = await getPdfDoc(pdfDocId);
            if (!doc) return { label: 'PDF not indexed yet', text: '' };
            const curPage = snap.pageNumber || snap.anchorIndex + 1 || 1;
            const start = Math.max(1, curPage - units);
            const pages = doc.pages.filter((p) => p.pageNumber >= start && p.pageNumber < curPage);
            return {
              label: pages.length > 0 ? `pp. ${pages[0].pageNumber}–${pages[pages.length - 1].pageNumber}` : 'Start of PDF',
              text: pages.map((p) => `[p. ${p.pageNumber}]\n${p.text}`).join('\n\n').slice(0, 6000),
            };
          }
          if (snap.sourceType === 'web' && snap.tabId) {
            try {
              return (await chrome.tabs.sendMessage(snap.tabId, {
                type: 'DOC_PREV_CONTEXT',
                anchorIndex: snap.anchorIndex,
                units,
              })) as { label: string; text: string };
            } catch {
              return { label: 'Unavailable', text: '' };
            }
          }
          return { label: 'Manual passage', text: '' };
        },
        searchDoc: async (query, scope, topK) => {
          if (snap.sourceType === 'pdf' && pdfDocId) {
            const doc = await getPdfDoc(pdfDocId);
            if (!doc) return [];
            return searchChunksBM25(doc.chunks, query, {
              scope,
              anchorPage: snap.pageNumber || snap.anchorIndex + 1,
              topK,
            });
          }
          if (snap.sourceType === 'web' && snap.tabId) {
            try {
              const res = (await chrome.tabs.sendMessage(snap.tabId, {
                type: 'DOC_SEARCH',
                query,
                scope,
                anchorIndex: snap.anchorIndex,
                topK,
              })) as { hits?: ReturnType<typeof searchChunksBM25> };
              return res?.hits ?? [];
            } catch {
              return [];
            }
          }
          return [];
        },
        readSection: async (idOrPage, radius) => {
          if (snap.sourceType === 'pdf' && pdfDocId) {
            const doc = await getPdfDoc(pdfDocId);
            if (!doc) return { label: idOrPage, text: '' };
            const pageNum = Number(idOrPage.replace(/^p-/i, '')) || 1;
            const start = Math.max(1, pageNum - radius);
            const end = Math.min(doc.totalPages, pageNum + radius);
            const pages = doc.pages.filter((p) => p.pageNumber >= start && p.pageNumber <= end);
            return {
              label: start === end ? `p. ${start}` : `pp. ${start}–${end}`,
              text: pages.map((p) => `[p. ${p.pageNumber}]\n${p.text}`).join('\n\n').slice(0, 6000),
            };
          }
          if (snap.sourceType === 'web' && snap.tabId) {
            try {
              return (await chrome.tabs.sendMessage(snap.tabId, {
                type: 'DOC_READ_SECTION',
                idOrPage,
                radius,
              })) as { label: string; text: string };
            } catch {
              return { label: idOrPage, text: '' };
            }
          }
          return { label: idOrPage, text: '' };
        },
        searchMyNotes: async (query, scope) =>
          searchPersonalNotes(query, { sourceId: currentSourceId || undefined, scope }),
      };
    },
    []
  );

  const generateAutoDeepQuizzes = useCallback(
    async (
      selectedText: string,
      aiResponse: string,
      chapterOrPage: string,
      currentMem: DocumentMemory | null,
      liveSettings: ExtensionSettings,
      historyId?: string
    ) => {
      if (!liveSettings.autoQuiz) return;
      const profile = getActiveProfile(liveSettings);
      if (!profile.apiKey.trim() && !profile.baseUrl.includes('localhost') && !profile.baseUrl.includes('127.0.0.1')) {
        return;
      }
      setQuizLoading(true);
      try {
        const { system, user } = buildDeepQuizPrompt({
          selectedText,
          aiResponse,
          chapterOrPage,
          memory: currentMem,
        });
        const res = await chatCompletion({
          profile,
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: user },
          ],
          temperature: 0.4,
        });
        const drafts = parseDeepQuizResponse(res.message.content ?? '', selectedText);
        if (drafts.length > 0) {
          setQuizDrafts(drafts);
          if (historyId) {
            const current = await loadRecentHistory();
            const match = current.find((e) => e.id === historyId);
            if (match) {
              await upsertRecentHistory({ ...match, quizDrafts: drafts });
            }
          }
        }
      } catch {
        // Non-fatal: study answer already succeeded
      } finally {
        setQuizLoading(false);
      }
    },
    []
  );

  const executeStudyAction = useCallback(
    async (
      action: 'explain' | 'summarize' | 'qa',
      snap: DocumentContextSnapshot,
      questionText?: string
    ) => {
      const liveSettings = await loadSettings();
      setSettings(liveSettings);
      const profile = getActiveProfile(liveSettings);
      setErrorMsg(null);
      setRateLimitInfo(null);

      if (
        !profile.apiKey.trim() &&
        !profile.baseUrl.includes('localhost') &&
        !profile.baseUrl.includes('127.0.0.1')
      ) {
        setErrorMsg(`Add an API key for "${profile.name}" in Library → Settings first.`);
        return;
      }

      const textToStudy = (snap.selectedText || snap.surroundingContext || '').trim();
      if (!textToStudy && action !== 'qa') {
        setErrorMsg('Highlight a passage on the page or PDF first (or paste text).');
        return;
      }

      let srcId = activeSourceId;
      let currentMem = memory;
      if (snap.url || snap.sourceId) {
        const src = await ensureSource({
          id: snap.sourceId,
          title: snap.title || 'Untitled',
          url: snap.url || `manual://${snap.title}`,
          kind: snap.sourceType === 'pdf' ? 'pdf' : 'article',
        });
        srcId = src.id;
        setActiveSourceId(src.id);
        currentMem = await getDocMemory(src.id);
        setMemory(currentMem);
      }

      const userLabel =
        action === 'explain'
          ? `Explain selection (${snap.chapterOrPage || 'passage'})`
          : action === 'summarize'
            ? `Summarize (${snap.chapterOrPage || 'passage'})`
            : questionText || '';

      const userTurn: Turn = {
        id: makeId('u'),
        role: 'user',
        content: userLabel,
        actionType: action,
        excerpt: textToStudy,
      };
      const assistantId = makeId('a');
      const assistantTurn: Turn = {
        id: assistantId,
        role: 'assistant',
        content: '',
        traces: [],
        actionType: action,
        excerpt: textToStudy,
      };

      const baseTurns = turns;
      const histId =
        action === 'explain' || action === 'summarize'
          ? makeId('hist')
          : activeHistoryIdRef.current || makeId('hist');
      activeHistoryIdRef.current = histId;
      setPreviewEntryId(null);

      setTurns((prev) => [...prev, userTurn, assistantTurn]);
      if (action === 'explain' || action === 'summarize') {
        setQuizDrafts([]);
      }
      setLoading(true);
      abortRef.current?.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;

      try {
        let finalAnswer = '';
        if (action === 'explain' || action === 'summarize') {
          const prompt =
            action === 'explain'
              ? buildExplainPrompt({
                  selectedText: textToStudy,
                  surroundingContext: snap.surroundingContext,
                  chapterOrPage: snap.chapterOrPage,
                  title: snap.title,
                  memory: currentMem,
                })
              : buildSummarizePrompt({
                  selectedText: textToStudy,
                  surroundingContext: snap.surroundingContext,
                  chapterOrPage: snap.chapterOrPage,
                  title: snap.title,
                  memory: currentMem,
                });

          finalAnswer = await streamChat({
            profile,
            messages: [
              { role: 'system', content: prompt.system },
              { role: 'user', content: prompt.user },
            ],
            signal: ctrl.signal,
            onToken: (_delta, full) => {
              setTurns((prev) =>
                prev.map((t) => (t.id === assistantId ? { ...t, content: full } : t))
              );
            },
          });

          void generateAutoDeepQuizzes(
            textToStudy,
            finalAnswer,
            snap.chapterOrPage || 'Passage',
            currentMem,
            liveSettings,
            histId
          );
        } else {
          // 3-tier backward-first + parallel tool escalation loop
          const history: ChatMessage[] = turns.slice(-6).map((t) => ({
            role: t.role,
            content: t.content,
          }));
          const sys = buildAgentSystemPrompt({
            title: snap.title || 'Active Document',
            chapterOrPage: snap.chapterOrPage || 'current location',
            memory: currentMem,
            retrievalMode: liveSettings.retrievalMode,
            hasWebSearch:
              liveSettings.webSearch.provider !== 'none' &&
              Boolean(liveSettings.webSearch.apiKey.trim()),
          });
          const userMsg = [
            textToStudy ? `Highlighted passage:\n"""\n${textToStudy.slice(0, 1800)}\n"""` : '',
            snap.surroundingContext && snap.surroundingContext.trim() !== textToStudy.trim()
              ? `Immediate window:\n"""\n${snap.surroundingContext.slice(0, 1200)}\n"""`
              : '',
            `Question: ${questionText || ''}`,
          ]
            .filter(Boolean)
            .join('\n\n');

          const docProvider = buildDocProvider(snap, srcId);
          const loopRes = await runAgentLoop({
            profile,
            systemPrompt: sys,
            history,
            userMessage: userMsg,
            docProvider,
            webSearchSettings: liveSettings.webSearch,
            enableTools: liveSettings.enableTools,
            retrievalMode: liveSettings.retrievalMode,
            signal: ctrl.signal,
            onTrace: (event) => {
              setTurns((prev) =>
                prev.map((t) => {
                  if (t.id !== assistantId) return t;
                  const existing = t.traces ?? [];
                  const idx = existing.findIndex((e) => e.id === event.id);
                  const nextTraces =
                    idx >= 0
                      ? existing.map((e, i) => (i === idx ? event : e))
                      : [...existing, event];
                  return { ...t, traces: nextTraces };
                })
              );
            },
            onToken: (_delta, full) => {
              setTurns((prev) =>
                prev.map((t) => (t.id === assistantId ? { ...t, content: full } : t))
              );
            },
          });
          finalAnswer = loopRes.answer;
        }

        setTurns((prev) =>
          prev.map((t) => (t.id === assistantId ? { ...t, content: finalAnswer } : t))
        );

        if (finalAnswer.trim()) {
          const now = Date.now();
          const recordedTurns = [
            ...baseTurns.map((t) => ({ role: t.role, content: t.content })),
            ...(action === 'qa' && userTurn.content.trim()
              ? [{ role: 'user' as const, content: userTurn.content }]
              : []),
            { role: 'assistant' as const, content: finalAnswer },
          ];
          void upsertRecentHistory({
            id: histId,
            surface: 'panel',
            actionType: action,
            title: snap.title || 'Active Reading',
            url: snap.url || '',
            chapterOrPage: snap.chapterOrPage || 'Passage',
            selectedText: textToStudy,
            turns: recordedTurns,
            sourceId: srcId || undefined,
            createdAt: now,
            updatedAt: now,
          });
        }
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') return;
        if (err instanceof RateLimitError) {
          setRateLimitInfo({
            profileName: err.profileName,
            retryAfter: err.retryAfterSeconds,
          });
        } else {
          setErrorMsg(err instanceof Error ? err.message : String(err));
        }
        setTurns((prev) => prev.filter((t) => t.id !== assistantId || t.content.length > 0));
      } finally {
        setLoading(false);
      }
    },
    [activeSourceId, buildDocProvider, generateAutoDeepQuizzes, memory, turns]
  );

  const handleClearPassage = useCallback(async () => {
    clearEpochRef.current += 1;
    setContext((prev) => ({
      ...prev,
      selectedText: '',
      surroundingContext: '',
      anchorIndex: 0,
    }));
    await clearPendingAction();
    passageRef.current?.focus();
    showToast('Passage cleared');
  }, [showToast]);

  const handlePendingAction = useCallback(
    async (action: PendingStudyAction) => {
      const epochAtStart = clearEpochRef.current;
      const snap: DocumentContextSnapshot = {
        sourceType: action.sourceType,
        sourceId: action.sourceId,
        title: action.title,
        url: action.url,
        chapterOrPage: action.chapterOrPage,
        selectedText: action.selectedText,
        surroundingContext: action.surroundingContext,
        anchorIndex: action.anchorIndex,
        pageNumber: action.pageNumber,
        totalLength: action.surroundingContext.length,
      };
      if (typeof chrome !== 'undefined' && chrome.tabs?.query) {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (tab?.id) snap.tabId = tab.id;
      }
      if (clearEpochRef.current !== epochAtStart) return;
      setContext(snap);
      await syncMemoryForSource(snap);
      if (clearEpochRef.current !== epochAtStart) return;

      if (action.action === 'quick_idea') {
        setIdeaPrefillExcerpt(action.selectedText || undefined);
        setShowIdeaModal(true);
        return;
      }

      if (action.action === 'explain' || action.action === 'summarize') {
        void executeStudyAction(action.action, snap);
      } else if (action.action === 'ask' && action.question) {
        void executeStudyAction('qa', snap, action.question);
      }
    },
    [executeStudyAction, syncMemoryForSource]
  );

  // Pick up queued actions on mount and live storage changes
  useEffect(() => {
    void consumePendingAction().then((pending) => {
      if (pending) {
        void handlePendingAction(pending);
      } else {
        void grabActiveTabContext();
      }
    });

    if (typeof chrome === 'undefined' || !chrome.storage?.onChanged) return;
    const listener = (
      changes: Record<string, chrome.storage.StorageChange>,
      area: string
    ) => {
      if ((area === 'session' || area === 'local') && changes[PENDING_ACTION_KEY]?.newValue) {
        void consumePendingAction().then((pending) => {
          if (pending) void handlePendingAction(pending);
        });
      }
    };
    chrome.storage.onChanged.addListener(listener);
    return () => chrome.storage.onChanged.removeListener(listener);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleSaveFullArticle = async () => {
    const snap = (await grabActiveTabContext()) ?? context;
    if (!snap.tabId || snap.sourceType !== 'web') {
      showToast('Open a blog or newsletter tab to save full article.');
      return;
    }
    try {
      const res = (await chrome.tabs.sendMessage(snap.tabId, {
        type: 'GET_FULL_ARTICLE',
      })) as { title: string; url: string; fullText: string } | undefined;
      if (!res?.fullText) {
        showToast('Could not extract article body.');
        return;
      }
      const src = await ensureSource({
        title: res.title,
        url: res.url,
        kind: 'article',
      });
      const now = Date.now();
      await upsertSavedItem({
        id: makeId('item'),
        sourceId: src.id,
        sourceTitle: src.title,
        sourceUrl: src.url,
        chapterOrPage: 'Full Article',
        selectedText: res.fullText.slice(0, 320),
        fullText: res.fullText.slice(0, 180_000),
        aiResponse: '',
        actionType: 'full_article',
        myNote: '',
        tags: ['full-article'],
        questionIds: [],
        createdAt: now,
        updatedAt: now,
      });
      await incrementUnsynced(1);
      showToast(`Saved full article (${Math.round(res.fullText.length / 1000)}k chars)`);
    } catch {
      showToast('Refresh the webpage and try again.');
    }
  };

  const handleSavePreviewToLibrary = async (entry: RecentHistoryEntry) => {
    if (entry.savedItemId) return;
    const lastAssistant = [...entry.turns].reverse().find((t) => t.role === 'assistant');
    const src = await ensureSource({
      id: entry.sourceId,
      title: entry.title || 'Untitled Source',
      url: entry.url || `manual://${entry.title || 'note'}`,
      kind: entry.url.startsWith('chrome-extension://') ? 'pdf' : 'article',
    });
    const now = Date.now();
    const itemId = makeId('item');
    const keptDrafts = (entry.quizDrafts ?? []).filter((d) => d.kept);
    const questionIds: string[] = [];

    for (const draft of keptDrafts) {
      const qId = makeId('q');
      questionIds.push(qId);
      await upsertQuizQuestion({
        id: qId,
        sourceId: src.id,
        savedItemId: itemId,
        chapterOrPage: entry.chapterOrPage || 'General',
        type: draft.type,
        question: draft.question,
        hint: draft.hint,
        keyPoints: draft.keyPoints,
        sourceExcerpt: draft.sourceExcerpt,
        status: 'banked',
        createdAt: now,
        updatedAt: now,
      });
    }

    await upsertSavedItem({
      id: itemId,
      sourceId: src.id,
      sourceTitle: src.title,
      sourceUrl: src.url,
      chapterOrPage: entry.chapterOrPage || 'General',
      selectedText: entry.selectedText,
      aiResponse: lastAssistant?.content || '',
      actionType: entry.actionType,
      myNote: '',
      tags: [],
      questionIds,
      createdAt: now,
      updatedAt: now,
    });

    await markHistorySaved(entry.id, itemId);
    await incrementUnsynced(1 + questionIds.length);
    showToast(
      questionIds.length > 0
        ? `Saved to Library (+${questionIds.length} quiz Q)`
        : 'Saved to Library'
    );
  };

  const handleSaveNote = async () => {
    const lastAssistant = [...turns].reverse().find((t) => t.role === 'assistant');
    if (!lastAssistant && !context.selectedText) return;

    const src = await ensureSource({
      id: context.sourceId,
      title: context.title || 'Untitled Source',
      url: context.url || `manual://${context.title || 'note'}`,
      kind: context.sourceType === 'pdf' ? 'pdf' : 'article',
    });
    const now = Date.now();
    const itemId = makeId('item');
    const keptDrafts = quizDrafts.filter((d) => d.kept);
    const questionIds: string[] = [];

    for (const draft of keptDrafts) {
      const qId = makeId('q');
      questionIds.push(qId);
      await upsertQuizQuestion({
        id: qId,
        sourceId: src.id,
        savedItemId: itemId,
        chapterOrPage: context.chapterOrPage || 'General',
        type: draft.type,
        question: draft.question,
        hint: draft.hint,
        keyPoints: draft.keyPoints,
        sourceExcerpt: draft.sourceExcerpt,
        status: 'banked',
        createdAt: now,
        updatedAt: now,
      });
    }

    const tags = tagsRaw
      .split(',')
      .map((t) => t.trim().replace(/^#/, ''))
      .filter(Boolean);

    await upsertSavedItem({
      id: itemId,
      sourceId: src.id,
      sourceTitle: src.title,
      sourceUrl: src.url,
      chapterOrPage: context.chapterOrPage || 'General',
      selectedText: context.selectedText || lastAssistant?.excerpt || '',
      aiResponse: lastAssistant?.content || '',
      actionType: lastAssistant?.actionType || 'explain',
      myNote: myNote.trim(),
      tags,
      questionIds,
      createdAt: now,
      updatedAt: now,
    });

    if (activeHistoryIdRef.current) {
      await markHistorySaved(activeHistoryIdRef.current, itemId);
    }

    // Update Document Memory deterministically on Save Note
    const existingMem = await getDocMemory(src.id);
    const profile = getActiveProfile(settings);
    let updatedMem: DocumentMemory = existingMem ?? {
      id: `mem-${src.id}`,
      sourceId: src.id,
      userGoal: '',
      runningSummary: '',
      keyTerms: [],
      confusionLog: [],
      recentAnchors: [],
      createdAt: now,
      updatedAt: now,
    };

    if (profile.apiKey.trim() || profile.baseUrl.includes('localhost')) {
      try {
        const memPrompt = buildMemoryUpdatePrompt({
          current: existingMem,
          chapterOrPage: context.chapterOrPage || 'General',
          selectedText: context.selectedText,
          aiResponse: lastAssistant?.content || '',
          myNote: myNote.trim(),
        });
        const memRes = await chatCompletion({
          profile,
          messages: [
            { role: 'system', content: memPrompt.system },
            { role: 'user', content: memPrompt.user },
          ],
          temperature: 0.2,
        });
        const parsed = extractJsonFromText<{
          runningSummary?: string;
          newTerms?: { term: string; definition: string }[];
          takeaway?: string;
          confusion?: { topic: string; note: string } | null;
        }>(memRes.message.content ?? '');
        if (parsed) {
          const newTerms = (parsed.newTerms ?? [])
            .filter((t) => t.term?.trim())
            .map((t) => ({
              term: t.term.trim(),
              definition: (t.definition || '').trim(),
              anchor: context.chapterOrPage || 'General',
            }));
          const existingTermNames = new Set(
            updatedMem.keyTerms.map((t) => t.term.toLowerCase())
          );
          const mergedTerms = [
            ...updatedMem.keyTerms,
            ...newTerms.filter((t) => !existingTermNames.has(t.term.toLowerCase())),
          ].slice(-25);

          const mergedConf = parsed.confusion?.topic
            ? [
                ...updatedMem.confusionLog,
                {
                  topic: parsed.confusion.topic,
                  note: parsed.confusion.note || '',
                  anchor: context.chapterOrPage || 'General',
                  createdAt: now,
                },
              ].slice(-12)
            : updatedMem.confusionLog;

          const mergedAnchors = parsed.takeaway
            ? [
                ...updatedMem.recentAnchors,
                {
                  chapterOrPage: context.chapterOrPage || 'General',
                  takeaway: parsed.takeaway,
                },
              ].slice(-6)
            : updatedMem.recentAnchors;

          updatedMem = {
            ...updatedMem,
            runningSummary: parsed.runningSummary?.trim() || updatedMem.runningSummary,
            keyTerms: mergedTerms,
            confusionLog: mergedConf,
            recentAnchors: mergedAnchors,
            updatedAt: now,
          };
        }
      } catch {
        // Fallback: append lightweight anchor without LLM call
        updatedMem = {
          ...updatedMem,
          recentAnchors: [
            ...updatedMem.recentAnchors,
            {
              chapterOrPage: context.chapterOrPage || 'General',
              takeaway: (myNote.trim() || context.selectedText).slice(0, 140),
            },
          ].slice(-6),
          updatedAt: now,
        };
      }
    }

    await upsertDocMemory(updatedMem);
    setMemory(updatedMem);
    await incrementUnsynced(1 + questionIds.length);
    setShowSaveDrawer(false);
    setMyNote('');
    setTagsRaw('');
    setQuizDrafts([]);
    showToast(
      `Saved note${questionIds.length ? ` + ${questionIds.length} deep quiz Q(s)` : ''} & updated memory`
    );
  };

  const handleSaveIdea = async (idea: IdeaNote) => {
    await upsertIdea(idea);
    await incrementUnsynced(1);
    showToast('Idea saved — view in Library → Ideas');
  };

  const handleCopyPrompt = async () => {
    const promptText = buildCopyablePrompt({
      title: context.title,
      chapterOrPage: context.chapterOrPage,
      selectedText: context.selectedText,
      surroundingContext: context.surroundingContext,
      question: input.trim() || undefined,
      memory,
    });
    await navigator.clipboard.writeText(promptText);
    showToast('Context + prompt copied to clipboard');
  };

  const activeProfile = getActiveProfile(settings);
  const canSave = turns.some((t) => t.role === 'assistant' && t.content.trim().length > 0);
  const keptQuizCount = quizDrafts.filter((d) => d.kept).length;

  return (
    <div className="h-screen flex flex-col bg-paper text-ink">
      {/* Calm Minimal Top Bar */}
      <header className="shrink-0 bg-paper border-b border-stone-200 px-3.5 py-2.5 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <BookOpen className="w-4 h-4 text-accent shrink-0" strokeWidth={1.75} />
          <span className="font-serif text-[15px] font-semibold tracking-tight text-ink whitespace-nowrap">
            Sidenote
          </span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => chrome.runtime.sendMessage({ type: 'OPEN_LIBRARY', tab: 'guide' })}
            title="How to use Sidenote (reuses existing tab)"
            className="px-2 py-1 rounded-md text-xs font-medium text-slate-600 hover:bg-stone-100 hover:text-ink transition-colors whitespace-nowrap"
          >
            Guide
          </button>
          <button
            type="button"
            onClick={() => chrome.runtime.sendMessage({ type: 'OPEN_LIBRARY' })}
            title="Open saved notes, ideas, and review questions"
            className="px-2 py-1 rounded-md text-xs font-medium text-slate-600 hover:bg-stone-100 hover:text-ink transition-colors whitespace-nowrap"
          >
            Library
          </button>
          <button
            type="button"
            data-testid="theme-toggle-btn"
            onClick={() => {
              const next = nextThemeMode(settings.theme);
              setSettings((prev) => ({ ...prev, theme: next }));
              void patchSettings({ theme: next });
            }}
            aria-label={`Theme: ${themeLabel(settings.theme)} (click to switch)`}
            title={`Theme: ${themeLabel(settings.theme)} (click to cycle System / Light / Dark)`}
            className="p-1.5 rounded-md hover:bg-stone-100 text-slate-600 hover:text-ink transition-colors"
          >
            {settings.theme === 'dark' ? (
              <Moon className="w-3.5 h-3.5" />
            ) : settings.theme === 'light' ? (
              <Sun className="w-3.5 h-3.5" />
            ) : (
              <Monitor className="w-3.5 h-3.5" />
            )}
          </button>
        </div>
      </header>

      {/* Focused Context & Action Area */}
      <div className="shrink-0 bg-paper border-b border-stone-200 px-3.5 py-3 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
          <span
            className="text-xs font-medium text-ink truncate min-w-0 flex-1"
            title={context.title || 'Current page'}
          >
            {context.title || 'Active Reading'}
          </span>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => void grabActiveTabContext(true)}
              aria-label="Grab highlighted text from the current tab"
              title="Pull highlighted text from the current tab"
              className="inline-flex items-center gap-1 whitespace-nowrap px-2 py-1 rounded-md border border-stone-200 bg-white hover:bg-stone-50 text-[11px] font-medium text-slate-700 transition-colors"
            >
              <RefreshCw className="w-3 h-3 shrink-0" /> Grab
            </button>
            <button
              type="button"
              onClick={() => void handleSaveFullArticle()}
              aria-label="Save full article text to your Library"
              title="Save the full cleaned article to read offline later"
              className="inline-flex items-center gap-1 whitespace-nowrap px-2 py-1 rounded-md border border-stone-200 bg-white hover:bg-stone-50 text-[11px] font-medium text-slate-700 transition-colors"
            >
              <BookmarkCheck className="w-3 h-3 shrink-0" /> Save article
            </button>
          </div>
        </div>

        {/* Always-editable serif passage box with Clear (×) button */}
        <div className="relative">
          <textarea
            ref={passageRef}
            data-testid="passage-textarea"
            aria-label="Highlighted or pasted passage"
            rows={3}
            value={context.selectedText}
            onChange={(e) => {
              const val = e.target.value;
              setContext((prev) => ({
                ...prev,
                selectedText: val,
                surroundingContext: val,
              }));
            }}
            placeholder="Highlight text on a page, or paste a passage here…"
            className="w-full resize-y rounded-lg border border-stone-200 bg-white pl-3 pr-9 py-2.5 text-xs font-serif text-ink placeholder:text-stone-500 focus:border-accent focus:outline-none transition-colors leading-relaxed"
          />
          <button
            type="button"
            data-testid="clear-passage-btn"
            aria-label="Clear passage"
            title="Clear this passage"
            onClick={() => void handleClearPassage()}
            className="absolute top-2 right-2 inline-flex items-center justify-center w-6 h-6 rounded-md hover:bg-stone-100 text-slate-500 hover:text-ink transition-colors"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Balanced Action Row */}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={loading}
            onClick={() => void executeStudyAction('explain', context)}
            title="Explain the passage clearly in plain language"
            className="min-w-0 flex-1 whitespace-nowrap px-3 py-2 rounded-md bg-accent hover:bg-accent-hover text-white text-xs font-semibold transition-colors disabled:opacity-50"
          >
            Explain
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={() => void executeStudyAction('summarize', context)}
            title="Summarize the main points and trade-offs"
            className="min-w-0 flex-1 whitespace-nowrap px-3 py-2 rounded-md border border-stone-300 bg-white hover:bg-stone-50 text-xs font-medium text-ink transition-colors disabled:opacity-50"
          >
            Summarize
          </button>
          <button
            type="button"
            onClick={() => void handleCopyPrompt()}
            aria-label="Copy passage and prompt"
            title="Copy passage and prompt to paste into any chat"
            className="shrink-0 p-2 rounded-md border border-stone-200 bg-white hover:bg-stone-50 text-slate-600 hover:text-ink transition-colors"
          >
            <Copy className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => {
              abortRef.current?.abort();
              activeHistoryIdRef.current = undefined;
              setPreviewEntryId(null);
              setTurns([]);
              setQuizDrafts([]);
              setErrorMsg(null);
              setRateLimitInfo(null);
            }}
            aria-label="Start a fresh conversation"
            title="Clear current thread and start over"
            className="shrink-0 p-2 rounded-md border border-stone-200 bg-white hover:bg-stone-50 text-slate-600 hover:text-ink transition-colors"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Quiet Collapsible Options Row */}
        <div>
          <button
            type="button"
            onClick={() => setShowOptions((v) => !v)}
            className="w-full flex items-center justify-between text-[11px] font-medium text-slate-600 hover:text-ink pt-0.5 transition-colors"
          >
            <span className="inline-flex items-center gap-1.5">
              <SlidersHorizontal className="w-3 h-3" />
              More options · {activeProfile.name}
            </span>
            {showOptions ? (
              <ChevronDown className="w-3.5 h-3.5" />
            ) : (
              <ChevronRight className="w-3.5 h-3.5" />
            )}
          </button>

          {showOptions && (
            <div className="mt-2 pt-2 border-t border-stone-200 space-y-2">
              <div className="grid grid-cols-2 gap-1.5">
                <select
                  value={settings.activeProfileId}
                  onChange={(e) => void patchSettings({ activeProfileId: e.target.value })}
                  aria-label="AI provider profile"
                  title="Switch which saved AI provider answers your notes"
                  className="text-[11px] font-medium bg-white border border-stone-200 text-ink rounded-md px-2 py-1.5 truncate focus:border-accent focus:outline-none"
                >
                  {settings.profiles.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
                <select
                  value={settings.retrievalMode}
                  onChange={(e) =>
                    void patchSettings({ retrievalMode: e.target.value as RetrievalMode })
                  }
                  aria-label="Context depth"
                  title="How far Sidenote looks when answering follow-up questions"
                  className="text-[11px] font-medium bg-white border border-stone-200 text-ink rounded-md px-2 py-1.5 focus:border-accent focus:outline-none"
                >
                  <option value="auto">Smart context</option>
                  <option value="passage_only">Passage only</option>
                  <option value="doc_and_web">Doc + Web</option>
                </select>
              </div>
              <input
                value={context.chapterOrPage}
                onChange={(e) =>
                  setContext((prev) => ({ ...prev, chapterOrPage: e.target.value }))
                }
                placeholder="Chapter, page, or section label (optional)"
                className="w-full rounded-md border border-stone-200 bg-white px-2.5 py-1.5 text-[11px] text-ink placeholder:text-stone-500 focus:border-accent focus:outline-none"
              />
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setIdeaPrefillExcerpt(context.selectedText || undefined);
                    setShowIdeaModal(true);
                  }}
                  title="Jot down a thought or connection (Alt+Shift+I)"
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-stone-200 bg-white hover:bg-stone-50 text-[11px] font-medium text-slate-700"
                >
                  <Lightbulb className="w-3 h-3" /> Save idea
                </button>
                <button
                  type="button"
                  onClick={() => setShowMemory(true)}
                  title="View or edit notes Sidenote remembers for this document"
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-stone-200 bg-white hover:bg-stone-50 text-[11px] font-medium text-slate-700"
                >
                  <Brain className="w-3 h-3" /> Reading memory
                </button>
                <button
                  type="button"
                  onClick={() => chrome.runtime.sendMessage({ type: 'OPEN_VIEWER' })}
                  title="Open the built-in PDF reader"
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-stone-200 bg-white hover:bg-stone-50 text-[11px] font-medium text-slate-700"
                >
                  <FileText className="w-3 h-3" /> PDF Reader
                </button>
                <SyncStatusButton
                  settings={settings}
                  compact
                  onOpenSettings={() =>
                    chrome.runtime.sendMessage({ type: 'OPEN_LIBRARY', tab: 'settings' })
                  }
                  onSynced={(msg) => showToast(msg)}
                />
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Scrollable Margin Notes Area */}
      <main className="flex-1 overflow-y-auto px-3.5 py-4 space-y-3.5">
        {turns.length === 0 && previewEntry && (() => {
          const actionLabel =
            previewEntry.actionType === 'explain'
              ? 'Explain'
              : previewEntry.actionType === 'summarize'
                ? 'Summary'
                : 'Ask';
          const keptCount = (previewEntry.quizDrafts ?? []).filter((d) => d.kept).length;
          const canOpenSource = isHttpUrl(previewEntry.url);
          const isSaved = Boolean(previewEntry.savedItemId);
          return (
            <div data-testid="history-preview" className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => setPreviewEntryId(null)}
                  className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-ink transition-colors"
                >
                  <ArrowLeft className="w-3.5 h-3.5" /> Back
                </button>
                <div className="flex items-center gap-1.5 text-[11px] text-slate-500">
                  <span className="px-1.5 py-0.5 rounded bg-stone-100 border border-stone-200 text-slate-700 font-medium">
                    {actionLabel}
                  </span>
                  <span>{formatRelativeTime(previewEntry.updatedAt)}</span>
                </div>
              </div>

              <div className="space-y-0.5">
                <p className="font-serif text-sm font-semibold text-ink leading-snug">
                  {previewEntry.title || 'Untitled'}
                </p>
                {previewEntry.chapterOrPage && (
                  <p className="text-[11px] text-slate-500">{previewEntry.chapterOrPage}</p>
                )}
              </div>

              {previewEntry.selectedText && (
                <blockquote className="border-l-2 border-stone-300 pl-2.5 py-0.5 text-xs font-serif text-slate-600 leading-relaxed line-clamp-4">
                  {previewEntry.selectedText}
                </blockquote>
              )}

              <div className="space-y-2.5">
                {previewEntry.turns.map((turn, idx) =>
                  turn.role === 'user' ? (
                    <div
                      key={`${previewEntry.id}-u-${idx}`}
                      className="ml-6 rounded-lg rounded-br-sm bg-ink text-white px-3 py-1.5 text-xs"
                    >
                      <p>{turn.content}</p>
                    </div>
                  ) : (
                    <div
                      key={`${previewEntry.id}-a-${idx}`}
                      className="border-l-2 border-accent pl-3 py-0.5 space-y-1"
                    >
                      <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                        Margin note
                      </p>
                      <MarkdownView content={turn.content} />
                    </div>
                  )
                )}
              </div>

              {keptCount > 0 && (
                <p className="text-[11px] text-slate-500 pt-1 border-t border-stone-200">
                  {keptCount} question{keptCount === 1 ? '' : 's'} saved for review
                </p>
              )}

              <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-stone-200">
                {canOpenSource && (
                  <button
                    type="button"
                    onClick={() => {
                      if (typeof chrome !== 'undefined' && chrome.tabs?.create) {
                        void chrome.tabs.create({ url: previewEntry.url });
                      } else {
                        window.open(previewEntry.url, '_blank', 'noopener');
                      }
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-stone-300 bg-white hover:bg-stone-50 text-[11px] font-medium text-ink transition-colors"
                  >
                    <ExternalLink className="w-3 h-3" /> Open source
                  </button>
                )}
                <button
                  type="button"
                  disabled={isSaved}
                  onClick={() => void handleSavePreviewToLibrary(previewEntry)}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-accent hover:bg-accent-hover text-white text-[11px] font-semibold transition-colors disabled:opacity-60"
                >
                  {isSaved ? (
                    <>
                      <Check className="w-3 h-3" /> Saved
                    </>
                  ) : (
                    <>
                      <Save className="w-3 h-3" /> Save to Library
                    </>
                  )}
                </button>
                <button
                  type="button"
                  aria-label="Remove from recent history"
                  title="Remove from recent history"
                  onClick={() => {
                    void removeRecentHistory(previewEntry.id);
                    setPreviewEntryId(null);
                  }}
                  className="ml-auto inline-flex items-center gap-1 px-2 py-1.5 rounded-md border border-stone-200 bg-white hover:bg-stone-50 text-[11px] text-slate-600 hover:text-ink transition-colors"
                >
                  <Trash2 className="w-3 h-3" /> Remove
                </button>
              </div>
            </div>
          );
        })()}

        {turns.length === 0 && !previewEntry && history.length > 0 && (
          <div data-testid="recent-history-list" className="space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                <Clock className="w-3 h-3" /> Recent ({history.length})
              </span>
              <button
                type="button"
                onClick={() => {
                  void clearRecentHistory();
                  showToast('Recent history cleared');
                }}
                className="text-[11px] text-slate-500 hover:text-ink transition-colors"
              >
                Clear
              </button>
            </div>

            <div className="divide-y divide-stone-200 rounded-lg border border-stone-200 bg-white overflow-hidden">
              {history.map((entry) => {
                const actionLabel =
                  entry.actionType === 'explain'
                    ? 'Explain'
                    : entry.actionType === 'summarize'
                      ? 'Summary'
                      : 'Ask';
                const canOpen = isHttpUrl(entry.url);
                const snippet =
                  entry.selectedText ||
                  entry.turns.find((t) => t.role === 'user')?.content ||
                  entry.turns.find((t) => t.role === 'assistant')?.content ||
                  '';
                return (
                  <div
                    key={entry.id}
                    role="button"
                    tabIndex={0}
                    data-testid="recent-history-row"
                    onClick={() => setPreviewEntryId(entry.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setPreviewEntryId(entry.id);
                      }
                    }}
                    className="w-full text-left px-3 py-2.5 hover:bg-stone-50 cursor-pointer transition-colors space-y-1"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="shrink-0 text-[10px] font-semibold text-accent">
                          {actionLabel}
                        </span>
                        <span className="text-[11px] font-medium text-ink truncate">
                          {entry.title || 'Untitled'}
                        </span>
                        {entry.savedItemId && (
                          <span className="shrink-0 text-[10px] font-medium text-slate-500">
                            · Saved
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <span className="text-[10px] text-slate-500">
                          {formatRelativeTime(entry.updatedAt)}
                        </span>
                        {canOpen && (
                          <button
                            type="button"
                            aria-label="Open source"
                            title="Open source page"
                            onClick={(e) => {
                              e.stopPropagation();
                              if (typeof chrome !== 'undefined' && chrome.tabs?.create) {
                                void chrome.tabs.create({ url: entry.url });
                              } else {
                                window.open(entry.url, '_blank', 'noopener');
                              }
                            }}
                            className="p-0.5 rounded hover:bg-stone-200 text-slate-500 hover:text-ink transition-colors"
                          >
                            <ExternalLink className="w-3 h-3" />
                          </button>
                        )}
                      </div>
                    </div>
                    {snippet && (
                      <p className="text-[11px] font-serif text-slate-600 truncate">
                        {snippet}
                      </p>
                    )}
                  </div>
                );
              })}
            </div>

            <div className="flex items-center gap-3 pt-1 text-[11px]">
              <button
                type="button"
                onClick={() =>
                  chrome.runtime.sendMessage({ type: 'OPEN_LIBRARY', tab: 'guide' })
                }
                className="font-medium text-accent hover:underline"
              >
                Read the 1-minute guide
              </button>
              <span className="text-stone-400">·</span>
              <button
                type="button"
                onClick={() =>
                  chrome.runtime.sendMessage({ type: 'OPEN_LIBRARY', tab: 'settings' })
                }
                className="text-slate-600 hover:text-ink"
              >
                Settings
              </button>
            </div>
          </div>
        )}

        {turns.length === 0 && !previewEntry && history.length === 0 && (
          <div className="py-8 px-2 space-y-3">
            <p className="font-serif text-sm font-semibold text-ink">
              Ready when you are
            </p>
            <p className="text-xs text-slate-600 leading-relaxed">
              Highlight any sentence on a blog, newsletter, or PDF to open a quiet margin note
              right on the page — or paste a passage above and click <strong>Explain</strong>.
            </p>
            <div className="flex items-center gap-3 pt-1 text-[11px]">
              <button
                type="button"
                onClick={() =>
                  chrome.runtime.sendMessage({ type: 'OPEN_LIBRARY', tab: 'guide' })
                }
                className="font-medium text-accent hover:underline"
              >
                Read the 1-minute guide
              </button>
              <span className="text-stone-400">·</span>
              <button
                type="button"
                onClick={() =>
                  chrome.runtime.sendMessage({ type: 'OPEN_LIBRARY', tab: 'settings' })
                }
                className="text-slate-600 hover:text-ink"
              >
                Settings
              </button>
            </div>
          </div>
        )}

        {turns.map((turn) => (
          <div
            key={turn.id}
            className={
              turn.role === 'user'
                ? 'ml-8 rounded-lg rounded-br-sm bg-ink text-white px-3 py-2 text-xs'
                : 'border-l-2 border-accent pl-3 py-0.5 space-y-1'
            }
          >
            {turn.role === 'assistant' && turn.traces && turn.traces.length > 0 && (
              <ToolTrace traces={turn.traces} />
            )}
            {turn.role === 'user' ? (
              <p>{turn.content}</p>
            ) : turn.content ? (
              <>
                <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                  Margin note
                </p>
                <MarkdownView content={turn.content} />
              </>
            ) : (
              <div className="flex items-center gap-1.5 text-xs text-slate-600">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-accent" />
                Reading passage…
              </div>
            )}
          </div>
        ))}

        {/* Quiet Spoiler-Free Review Questions Footnote */}
        {(quizLoading || quizDrafts.length > 0) && (
          <div className="space-y-1.5 pt-2 border-t border-stone-200">
            <div className="flex items-center justify-between text-[11px] font-medium text-slate-600">
              <span>
                {quizLoading
                  ? 'Drafting review questions…'
                  : `${keptQuizCount} question${keptQuizCount === 1 ? '' : 's'} saved for review`}
              </span>
              {quizLoading && <Loader2 className="w-3 h-3 animate-spin text-accent" />}
            </div>
            {quizDrafts.map((draft, idx) => (
              <QuizDraftCard
                key={draft.tempId}
                draft={draft}
                index={idx}
                onToggleKeep={(id) =>
                  setQuizDrafts((prev) =>
                    prev.map((d) => (d.tempId === id ? { ...d, kept: !d.kept } : d))
                  )
                }
              />
            ))}
          </div>
        )}

        {rateLimitInfo && (
          <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 space-y-2">
            <div className="flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <p>
                <strong>{rateLimitInfo.profileName}</strong> hit HTTP 429 (cooldown ~
                {rateLimitInfo.retryAfter}s). Switch to another configured provider profile to
                keep reading.
              </p>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {settings.profiles
                .filter((p) => p.id !== settings.activeProfileId)
                .map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => {
                      void patchSettings({ activeProfileId: p.id });
                      setRateLimitInfo(null);
                    }}
                    className="px-2 py-1 rounded bg-amber-700 text-white text-[11px] font-medium hover:bg-amber-800"
                  >
                    Switch to {p.name}
                  </button>
                ))}
              <button
                type="button"
                onClick={() =>
                  chrome.runtime.sendMessage({ type: 'OPEN_LIBRARY', tab: 'settings' })
                }
                className="px-2 py-1 rounded border border-amber-400 text-[11px] font-medium hover:bg-amber-100"
              >
                Manage Profiles
              </button>
            </div>
          </div>
        )}

        {errorMsg && (
          <div className="rounded-lg border border-rose-200 bg-rose-50 p-2.5 text-xs text-rose-800">
            {errorMsg}
          </div>
        )}

        {/* Save Note Drawer */}
        {canSave && !showSaveDrawer && (
          <button
            type="button"
            onClick={() => setShowSaveDrawer(true)}
            className="w-full py-2 rounded-lg border border-accent/40 bg-accent-muted hover:bg-accent-soft text-accent text-xs font-semibold inline-flex items-center justify-center gap-1.5"
          >
            <Save className="w-3.5 h-3.5" />
            Save to Library
            {quizDrafts.filter((d) => d.kept).length > 0 &&
              ` (+${quizDrafts.filter((d) => d.kept).length} review Q)`}
          </button>
        )}

        {showSaveDrawer && (
          <div className="rounded-xl border border-accent/40 bg-white p-3 space-y-2 shadow-sm">
            <p className="text-xs font-semibold text-accent">Save Highlight, Note &amp; Quizzes</p>
            <textarea
              rows={3}
              value={myNote}
              onChange={(e) => setMyNote(e.target.value)}
              placeholder="Your thoughts, intuition, or open confusion in Markdown…"
              className="w-full rounded-lg border border-zinc-300 px-2.5 py-1.5 text-xs focus:border-accent focus:outline-none"
            />
            <input
              value={tagsRaw}
              onChange={(e) => setTagsRaw(e.target.value)}
              placeholder="Tags (comma-separated, e.g. ml, attention)"
              className="w-full rounded-lg border border-zinc-300 px-2.5 py-1.5 text-xs focus:border-accent focus:outline-none"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowSaveDrawer(false)}
                className="px-2.5 py-1 rounded border border-zinc-300 text-xs text-zinc-700"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleSaveNote()}
                className="inline-flex items-center gap-1 px-3 py-1 rounded bg-accent hover:bg-accent-hover text-white text-xs font-medium"
              >
                <Check className="w-3.5 h-3.5" /> Save &amp; Update Memory
              </button>
            </div>
          </div>
        )}

        <div ref={bottomRef} />
      </main>

      {/* Composer */}
      <footer className="shrink-0 border-t border-zinc-200 bg-white p-2.5">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!input.trim() || loading) return;
            const q = input.trim();
            setInput('');
            void executeStudyAction('qa', context, q);
          }}
          className="flex items-end gap-1.5"
        >
          <textarea
            rows={1}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                if (!input.trim() || loading) return;
                const q = input.trim();
                setInput('');
                void executeStudyAction('qa', context, q);
              }
            }}
            placeholder="Ask follow-up (escalates backward → web)…"
            className="flex-1 resize-none rounded-lg border border-stone-300 px-3 py-2 text-xs text-ink placeholder:text-stone-500 max-h-24 focus:border-accent focus:outline-none transition-colors"
          />
          {loading ? (
            <button
              type="button"
              onClick={() => abortRef.current?.abort()}
              className="p-2 rounded-lg bg-rose-600 text-white hover:bg-rose-700"
              title="Stop generation"
            >
              <Square className="w-3.5 h-3.5 fill-current" />
            </button>
          ) : (
            <button
              type="submit"
              disabled={!input.trim()}
              className="p-2 rounded-lg bg-accent text-white hover:bg-accent-hover disabled:opacity-40"
              title="Send question"
            >
              <Send className="w-3.5 h-3.5" />
            </button>
          )}
        </form>
      </footer>

      {toast && (
        <div className="fixed bottom-16 left-1/2 -translate-x-1/2 z-50 bg-ink text-white text-[11px] px-3 py-1.5 rounded-lg shadow-lg whitespace-nowrap">
          {toast}
        </div>
      )}

      <MemoryDrawer
        open={showMemory}
        sourceTitle={context.title || 'Active Document'}
        sourceId={activeSourceId || 'manual'}
        memory={memory}
        onClose={() => setShowMemory(false)}
        onSave={async (next) => {
          await upsertDocMemory(next);
          setMemory(next);
          await incrementUnsynced(1);
          showToast('Document Memory saved');
        }}
      />

      <IdeaCaptureModal
        open={showIdeaModal}
        defaultSourceId={activeSourceId || undefined}
        defaultSourceTitle={context.title}
        defaultChapterOrPage={context.chapterOrPage}
        defaultExcerpt={ideaPrefillExcerpt}
        onClose={() => setShowIdeaModal(false)}
        onSave={handleSaveIdea}
      />
    </div>
  );
}
