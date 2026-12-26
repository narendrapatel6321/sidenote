import {
  queuePendingAction,
  loadSettings,
  patchSettings,
  resetUnsynced,
  getActiveProfile,
  incrementUnsynced,
  makeId,
} from './lib/settings';
import { isDriveTokenValid, syncWithGoogleDrive } from './lib/googleDrive';
import { markHistorySaved, upsertRecentHistory } from './lib/history';
import {
  ensureSource,
  getDocMemory,
  searchPersonalNotes,
  upsertDocMemory,
  upsertIdea,
  upsertQuizQuestion,
  upsertSavedItem,
} from './lib/db';
import { runAgentLoop } from './lib/agentLoop';
import { chatCompletion, extractJsonFromText, RateLimitError, type ChatMessage } from './lib/llm';
import {
  buildAgentSystemPrompt,
  buildDeepQuizPrompt,
  buildExplainPrompt,
  buildMemoryUpdatePrompt,
  buildSummarizePrompt,
  parseDeepQuizResponse,
} from './lib/prompts';
import type { DocumentProvider } from './lib/tools';
import type {
  DocumentMemory,
  IdeaStatus,
  QuizDraft,
  ToolTraceEvent,
} from './lib/types';

const ALARM_SILENT_SYNC = 'study-companion-silent-sync';

const tabNavLocks = new Map<string, Promise<void>>();
const lastCreatedTabIds = new Map<string, number>();

async function openOrFocusExtensionTabImpl(
  page: 'library.html' | 'viewer.html',
  hashOrQuery = ''
): Promise<void> {
  const baseUrl = chrome.runtime.getURL(page);
  const targetUrl = `${baseUrl}${hashOrQuery}`;

  // Fast path: reuse the tab we just opened even before documentUrl finishes registering
  const cachedId = lastCreatedTabIds.get(page);
  if (cachedId !== undefined) {
    try {
      const existing = await chrome.tabs.get(cachedId);
      const isOurTab = !existing.url || existing.url.startsWith(baseUrl);
      if (existing.id !== undefined && isOurTab) {
        const shouldUpdateUrl = Boolean(hashOrQuery) && existing.url !== targetUrl;
        await chrome.tabs.update(existing.id, {
          active: true,
          ...(shouldUpdateUrl ? { url: targetUrl } : {}),
        });
        if (existing.windowId !== undefined) {
          await chrome.windows.update(existing.windowId, { focused: true }).catch(() => {});
        }
        return;
      }
      lastCreatedTabIds.delete(page);
    } catch {
      lastCreatedTabIds.delete(page);
    }
  }

  // Use MV3 chrome.runtime.getContexts (no extra "tabs" permission needed!)
  // to reliably find existing extension tabs after service worker restarts.
  if (typeof chrome.runtime.getContexts === 'function') {
    const contexts = await chrome.runtime.getContexts({
      contextTypes: ['TAB' as chrome.runtime.ContextType],
    });
    const match = contexts.find(
      (c) => c.documentUrl && c.documentUrl.startsWith(baseUrl) && c.tabId >= 0
    );
    if (match) {
      lastCreatedTabIds.set(page, match.tabId);
      const shouldUpdateUrl = Boolean(hashOrQuery) && match.documentUrl !== targetUrl;
      await chrome.tabs.update(match.tabId, {
        active: true,
        ...(shouldUpdateUrl ? { url: targetUrl } : {}),
      });
      if (match.windowId >= 0) {
        await chrome.windows.update(match.windowId, { focused: true }).catch(() => {});
      }
      return;
    }
  }

  // Fallback for older runtimes using url filter pattern
  const fallbackTabs = await chrome.tabs.query({ url: `${baseUrl}*` }).catch(() => []);
  const tabMatch = fallbackTabs.find((t) => t.id !== undefined);
  if (tabMatch?.id !== undefined) {
    lastCreatedTabIds.set(page, tabMatch.id);
    const shouldUpdateUrl = Boolean(hashOrQuery) && tabMatch.url !== targetUrl;
    await chrome.tabs.update(tabMatch.id, {
      active: true,
      ...(shouldUpdateUrl ? { url: targetUrl } : {}),
    });
    if (tabMatch.windowId !== undefined) {
      await chrome.windows.update(tabMatch.windowId, { focused: true }).catch(() => {});
    }
    return;
  }

  const created = await chrome.tabs.create({ url: targetUrl });
  if (created.id !== undefined) {
    lastCreatedTabIds.set(page, created.id);
  }
}

function openOrFocusExtensionTab(
  page: 'library.html' | 'viewer.html',
  hashOrQuery = ''
): Promise<void> {
  const prev = tabNavLocks.get(page) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(() => openOrFocusExtensionTabImpl(page, hashOrQuery));
  tabNavLocks.set(page, next);
  return next;
}

function registerMenus(): void {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: 'study-selection',
      title: 'Explain in Sidenote panel',
      contexts: ['selection'],
    });
    chrome.contextMenus.create({
      id: 'quick-idea-selection',
      title: 'Save as idea in Sidenote',
      contexts: ['selection', 'page'],
    });
    chrome.contextMenus.create({
      id: 'open-pdf-reader',
      title: 'Open PDF Reader',
      contexts: ['action', 'page'],
    });
    chrome.contextMenus.create({
      id: 'open-pdf-link',
      title: 'Open PDF in Sidenote',
      contexts: ['link'],
    });
  });
}

chrome.runtime.onInstalled.addListener((details) => {
  if (chrome.sidePanel?.setPanelBehavior) {
    chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  }
  registerMenus();
  chrome.alarms.create(ALARM_SILENT_SYNC, { periodInMinutes: 30 });
  if (details.reason === 'install') {
    void openOrFocusExtensionTab('library.html', '#guide');
  }
});

chrome.runtime.onStartup.addListener(() => {
  if (chrome.sidePanel?.setPanelBehavior) {
    chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  }
  registerMenus();
});

async function openSidePanelForTab(tabId?: number): Promise<void> {
  if (!chrome.sidePanel?.open || tabId === undefined) return;
  try {
    await chrome.sidePanel.open({ tabId });
  } catch {
    // Some Chromium/Brave states block programmatic open without fresh gesture.
  }
}

async function captureTabSelection(tabId: number): Promise<string> {
  try {
    const res = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => (window.getSelection()?.toString() || '').trim(),
    });
    return String(res?.[0]?.result ?? '');
  } catch {
    return '';
  }
}

function buildTabDocProvider(
  tabId: number | undefined,
  anchorIndex: number,
  sourceId: string
): DocumentProvider {
  return {
    getPreviousContext: async (units) => {
      if (tabId === undefined) return { label: 'Start', text: '' };
      try {
        return (await chrome.tabs.sendMessage(tabId, {
          type: 'DOC_PREV_CONTEXT',
          anchorIndex,
          units,
        })) as { label: string; text: string };
      } catch {
        return { label: 'Unavailable', text: '' };
      }
    },
    searchDoc: async (query, scope, topK) => {
      if (tabId === undefined) return [];
      try {
        const res = (await chrome.tabs.sendMessage(tabId, {
          type: 'DOC_SEARCH',
          query,
          scope,
          anchorIndex,
          topK,
        })) as { hits?: Awaited<ReturnType<DocumentProvider['searchDoc']>> };
        return res?.hits ?? [];
      } catch {
        return [];
      }
    },
    readSection: async (idOrPage, radius) => {
      if (tabId === undefined) return { label: idOrPage, text: '' };
      try {
        return (await chrome.tabs.sendMessage(tabId, {
          type: 'DOC_READ_SECTION',
          idOrPage,
          radius,
        })) as { label: string; text: string };
      } catch {
        return { label: idOrPage, text: '' };
      }
    },
    searchMyNotes: async (query, scope) =>
      searchPersonalNotes(query, { sourceId: sourceId || undefined, scope }),
  };
}

interface InlineStudyPayload {
  action: 'explain' | 'summarize' | 'ask';
  title: string;
  url: string;
  chapterOrPage: string;
  selectedText: string;
  surroundingContext: string;
  anchorIndex: number;
  question?: string;
  history?: { role: 'user' | 'assistant'; content: string }[];
  historyId?: string;
}

async function handleInlineStudyAction(
  payload: InlineStudyPayload,
  tabId?: number
): Promise<{
  ok: boolean;
  answer?: string;
  traces?: ToolTraceEvent[];
  quizDrafts?: QuizDraft[];
  profileName?: string;
  sourceId?: string;
  historyId?: string;
  error?: string;
  missingKey?: boolean;
  rateLimited?: { profileName: string; retryAfter: number };
}> {
  const settings = await loadSettings();
  const profile = getActiveProfile(settings);
  const isLocal =
    profile.baseUrl.includes('localhost') || profile.baseUrl.includes('127.0.0.1');

  if (!profile.apiKey.trim() && !isLocal) {
    return {
      ok: false,
      missingKey: true,
      profileName: profile.name,
      error: `Add an API key for "${profile.name}" in Library → Settings to answer inline.`,
    };
  }

  const src = await ensureSource({
    title: payload.title || 'Webpage',
    url: payload.url || `manual://${payload.title || 'note'}`,
    kind: 'article',
  });
  const memory = await getDocMemory(src.id);
  const traces: ToolTraceEvent[] = [];

  try {
    let answer = '';
    if (payload.action === 'explain' || payload.action === 'summarize') {
      const prompt =
        payload.action === 'explain'
          ? buildExplainPrompt({
              selectedText: payload.selectedText,
              surroundingContext: payload.surroundingContext,
              chapterOrPage: payload.chapterOrPage,
              title: payload.title,
              memory,
            })
          : buildSummarizePrompt({
              selectedText: payload.selectedText,
              surroundingContext: payload.surroundingContext,
              chapterOrPage: payload.chapterOrPage,
              title: payload.title,
              memory,
            });
      const res = await chatCompletion({
        profile,
        messages: [
          { role: 'system', content: prompt.system },
          { role: 'user', content: prompt.user },
        ],
        temperature: 0.3,
      });
      answer = (res.message.content ?? '').trim();
    } else {
      const sys = buildAgentSystemPrompt({
        title: payload.title || 'Webpage',
        chapterOrPage: payload.chapterOrPage || 'Article',
        memory,
        retrievalMode: settings.retrievalMode,
        hasWebSearch:
          settings.webSearch.provider !== 'none' &&
          Boolean(settings.webSearch.apiKey.trim()),
      });
      const history: ChatMessage[] = (payload.history ?? []).slice(-6).map((h) => ({
        role: h.role,
        content: h.content,
      }));
      const userMsg = [
        payload.selectedText
          ? `Highlighted passage:\n"""\n${payload.selectedText.slice(0, 1800)}\n"""`
          : '',
        payload.surroundingContext &&
        payload.surroundingContext.trim() !== payload.selectedText.trim()
          ? `Immediate window:\n"""\n${payload.surroundingContext.slice(0, 1200)}\n"""`
          : '',
        `Question: ${payload.question || ''}`,
      ]
        .filter(Boolean)
        .join('\n\n');

      const loopRes = await runAgentLoop({
        profile,
        systemPrompt: sys,
        history,
        userMessage: userMsg,
        docProvider: buildTabDocProvider(tabId, payload.anchorIndex || 0, src.id),
        webSearchSettings: settings.webSearch,
        enableTools: settings.enableTools,
        retrievalMode: settings.retrievalMode,
      });
      answer = loopRes.answer;
      traces.push(...loopRes.traces);
    }

    // Silently draft 1-2 sealed deep quiz questions when Explain / Summarize succeeds
    let quizDrafts: QuizDraft[] = [];
    if (
      settings.autoQuiz &&
      answer &&
      (payload.action === 'explain' || payload.action === 'summarize')
    ) {
      try {
        const qp = buildDeepQuizPrompt({
          selectedText: payload.selectedText,
          aiResponse: answer,
          chapterOrPage: payload.chapterOrPage || 'Article',
          memory,
        });
        const qr = await chatCompletion({
          profile,
          messages: [
            { role: 'system', content: qp.system },
            { role: 'user', content: qp.user },
          ],
          temperature: 0.4,
        });
        quizDrafts = parseDeepQuizResponse(
          qr.message.content ?? '',
          payload.selectedText
        );
      } catch {
        quizDrafts = [];
      }
    }

    // Record into local rolling Recent History (never synced to Drive)
    const historyId = payload.historyId || makeId('hist');
    try {
      const now = Date.now();
      const recordedTurns = [
        ...(payload.history ?? []).filter((h) => h.content.trim().length > 0),
        { role: 'assistant' as const, content: answer },
      ];
      await upsertRecentHistory({
        id: historyId,
        surface: 'inline',
        actionType: payload.action === 'ask' ? 'qa' : payload.action,
        title: payload.title || 'Webpage',
        url: payload.url || '',
        chapterOrPage: payload.chapterOrPage || 'Article',
        selectedText: payload.selectedText || '',
        turns: recordedTurns,
        quizDrafts,
        sourceId: src.id,
        createdAt: now,
        updatedAt: now,
      });
    } catch {
      // Non-fatal: inline answer already succeeded
    }

    return {
      ok: true,
      answer,
      traces,
      quizDrafts,
      profileName: profile.name,
      sourceId: src.id,
      historyId,
    };
  } catch (err) {
    if (err instanceof RateLimitError) {
      return {
        ok: false,
        profileName: err.profileName,
        rateLimited: {
          profileName: err.profileName,
          retryAfter: err.retryAfterSeconds,
        },
        error: err.message,
      };
    }
    return {
      ok: false,
      profileName: profile.name,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

async function handleInlineSaveNote(payload: {
  sourceId?: string;
  historyId?: string;
  title: string;
  url: string;
  chapterOrPage: string;
  selectedText: string;
  aiResponse: string;
  actionType: 'explain' | 'summarize' | 'qa';
  myNote?: string;
  tags?: string[];
  quizDrafts?: QuizDraft[];
}): Promise<{ ok: boolean; quizCount: number }> {
  const src = await ensureSource({
    id: payload.sourceId,
    title: payload.title || 'Webpage',
    url: payload.url || `manual://${payload.title || 'note'}`,
    kind: 'article',
  });
  const now = Date.now();
  const itemId = makeId('item');
  const kept = (payload.quizDrafts ?? []).filter((d) => d.kept);
  const questionIds: string[] = [];

  for (const draft of kept) {
    const qId = makeId('q');
    questionIds.push(qId);
    await upsertQuizQuestion({
      id: qId,
      sourceId: src.id,
      savedItemId: itemId,
      chapterOrPage: payload.chapterOrPage || 'General',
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
    chapterOrPage: payload.chapterOrPage || 'General',
    selectedText: payload.selectedText,
    aiResponse: payload.aiResponse,
    actionType: payload.actionType,
    myNote: (payload.myNote ?? '').trim(),
    tags: payload.tags ?? [],
    questionIds,
    createdAt: now,
    updatedAt: now,
  });

  if (payload.historyId) {
    await markHistorySaved(payload.historyId, itemId);
  }

  // Update Document Memory quietly on save
  const existingMem = await getDocMemory(src.id);
  const settings = await loadSettings();
  const profile = getActiveProfile(settings);
  let nextMem: DocumentMemory = existingMem ?? {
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
      const mp = buildMemoryUpdatePrompt({
        current: existingMem,
        chapterOrPage: payload.chapterOrPage || 'General',
        selectedText: payload.selectedText,
        aiResponse: payload.aiResponse,
        myNote: (payload.myNote ?? '').trim(),
      });
      const mr = await chatCompletion({
        profile,
        messages: [
          { role: 'system', content: mp.system },
          { role: 'user', content: mp.user },
        ],
        temperature: 0.2,
      });
      const parsed = extractJsonFromText<{
        runningSummary?: string;
        newTerms?: { term: string; definition: string }[];
        takeaway?: string;
      }>(mr.message.content ?? '');
      if (parsed) {
        const seen = new Set(nextMem.keyTerms.map((t) => t.term.toLowerCase()));
        const addedTerms = (parsed.newTerms ?? [])
          .filter((t) => t.term?.trim() && !seen.has(t.term.trim().toLowerCase()))
          .map((t) => ({
            term: t.term.trim(),
            definition: (t.definition || '').trim(),
            anchor: payload.chapterOrPage || 'General',
          }));
        nextMem = {
          ...nextMem,
          runningSummary: parsed.runningSummary?.trim() || nextMem.runningSummary,
          keyTerms: [...nextMem.keyTerms, ...addedTerms].slice(-25),
          recentAnchors: parsed.takeaway
            ? [
                ...nextMem.recentAnchors,
                { chapterOrPage: payload.chapterOrPage || 'General', takeaway: parsed.takeaway },
              ].slice(-6)
            : nextMem.recentAnchors,
          updatedAt: now,
        };
      }
    } catch {
      nextMem = {
        ...nextMem,
        recentAnchors: [
          ...nextMem.recentAnchors,
          {
            chapterOrPage: payload.chapterOrPage || 'General',
            takeaway: (payload.myNote?.trim() || payload.selectedText).slice(0, 140),
          },
        ].slice(-6),
        updatedAt: now,
      };
    }
  }
  await upsertDocMemory(nextMem);
  await incrementUnsynced(1 + questionIds.length);
  return { ok: true, quizCount: questionIds.length };
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  const tabId = tab?.id;
  if (info.menuItemId === 'study-selection' && tabId !== undefined) {
    const selectedText = (info.selectionText || '').trim();
    await queuePendingAction({
      id: makeId('act'),
      sourceType: 'web',
      title: tab?.title || 'Webpage',
      url: tab?.url || '',
      chapterOrPage: '',
      selectedText,
      surroundingContext: selectedText,
      anchorIndex: 0,
      action: 'explain',
      createdAt: Date.now(),
    });
    await openSidePanelForTab(tabId);
    return;
  }

  if (info.menuItemId === 'quick-idea-selection' && tabId !== undefined) {
    const selectedText = (info.selectionText || (await captureTabSelection(tabId))).trim();
    await queuePendingAction({
      id: makeId('idea'),
      sourceType: 'web',
      title: tab?.title || 'Webpage',
      url: tab?.url || '',
      chapterOrPage: '',
      selectedText,
      surroundingContext: '',
      anchorIndex: 0,
      action: 'quick_idea',
      createdAt: Date.now(),
    });
    await openSidePanelForTab(tabId);
    return;
  }

  if (info.menuItemId === 'open-pdf-reader') {
    await openOrFocusExtensionTab('viewer.html');
    return;
  }

  if (info.menuItemId === 'open-pdf-link' && info.linkUrl) {
    await openOrFocusExtensionTab('viewer.html', `?url=${encodeURIComponent(info.linkUrl)}`);
  }
});

// Alt+Shift+I: capture active tab URL/title/selection BEFORE opening Side Panel
chrome.commands.onCommand.addListener(async (command) => {
  if (command !== 'quick-idea') return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const tabId = tab?.id;
  const selectedText = tabId !== undefined ? await captureTabSelection(tabId) : '';
  const isViewer = Boolean(tab?.url?.startsWith(chrome.runtime.getURL('viewer.html')));

  await queuePendingAction({
    id: makeId('idea'),
    sourceType: isViewer ? 'pdf' : 'web',
    title: tab?.title || 'Untitled',
    url: tab?.url || '',
    chapterOrPage: '',
    selectedText,
    surroundingContext: '',
    anchorIndex: 0,
    action: 'quick_idea',
    createdAt: Date.now(),
  });

  await openSidePanelForTab(tabId);
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === 'INLINE_STUDY_ACTION') {
    handleInlineStudyAction(message.payload as InlineStudyPayload, sender.tab?.id)
      .then((res) => sendResponse(res))
      .catch((err) =>
        sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) })
      );
    return true;
  }

  if (message?.type === 'INLINE_SAVE_NOTE') {
    handleInlineSaveNote(message.payload)
      .then((res) => sendResponse(res))
      .catch((err) =>
        sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) })
      );
    return true;
  }

  if (message?.type === 'INLINE_SAVE_IDEA') {
    const p = message.payload as {
      title: string;
      body: string;
      tags: string[];
      sourceTitle?: string;
      chapterOrPage?: string;
      linkedExcerpt?: string;
      status: IdeaStatus;
      revisitAt?: number;
    };
    const now = Date.now();
    upsertIdea({
      id: makeId('idea'),
      title: p.title || p.body.slice(0, 60) || 'Untitled Idea',
      body: p.body,
      tags: p.tags,
      sourceTitle: p.sourceTitle,
      chapterOrPage: p.chapterOrPage,
      linkedExcerpt: p.linkedExcerpt,
      status: p.status,
      revisitAt: p.revisitAt,
      createdAt: now,
      updatedAt: now,
    })
      .then(() => incrementUnsynced(1))
      .then(() => sendResponse({ ok: true }))
      .catch((err) =>
        sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) })
      );
    return true;
  }

  if (message?.type === 'OPEN_SIDE_PANEL') {
    const tabId = message.tabId ?? sender.tab?.id;
    openSidePanelForTab(tabId)
      .then(() => sendResponse({ ok: true }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  if (message?.type === 'OPEN_VIEWER') {
    const query = message.url ? `?url=${encodeURIComponent(String(message.url))}` : '';
    openOrFocusExtensionTab('viewer.html', query).then(() => sendResponse({ ok: true }));
    return true;
  }

  if (message?.type === 'OPEN_LIBRARY') {
    const tabHash = message.tab ? `#${String(message.tab)}` : '';
    openOrFocusExtensionTab('library.html', tabHash).then(() => sendResponse({ ok: true }));
    return true;
  }

  return false;
});

// Optional silent background sync ONLY when Drive token is still valid.
chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name !== ALARM_SILENT_SYNC) return;
  try {
    const settings = await loadSettings();
    if (
      settings.unsyncedChanges === 0 ||
      !settings.googleDrive.clientId ||
      !isDriveTokenValid(settings.googleDrive)
    ) {
      return;
    }
    const { updatedDrive } = await syncWithGoogleDrive(settings.googleDrive, false);
    await patchSettings({ googleDrive: updatedDrive });
    await resetUnsynced();
  } catch {
    // Silent failure; user can click End Session & Sync manually.
  }
});
