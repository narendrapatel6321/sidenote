import { Readability } from '@mozilla/readability';
import {
  chunkSections,
  findBestChunkIndex,
  normalizeWhitespace,
  type SectionBlock,
} from './lib/chunker';
import { searchChunksBM25 } from './lib/search';
import { SETTINGS_KEY, PENDING_ACTION_KEY, makeId } from './lib/settings';
import { resolveEffectiveTheme } from './lib/theme';
import type {
  DocChunk,
  ExtensionSettings,
  IdeaStatus,
  PendingStudyAction,
  QuizDraft,
  ThemeMode,
  ToolTraceEvent,
} from './lib/types';

// Guard against duplicate listener registration when injected on demand
const scWin = window as unknown as { __studyCompanionLoaded?: boolean };
const alreadyLoaded = Boolean(scWin.__studyCompanionLoaded);
scWin.__studyCompanionLoaded = true;

interface ExtractedPageCache {
  url: string;
  signature: string;
  title: string;
  fullText: string;
  sections: SectionBlock[];
  chunks: DocChunk[];
}

let cachedPage: ExtractedPageCache | null = null;
let popoverEnabled = true;
let themeMode: ThemeMode = 'system';

function syncHostTheme(): void {
  if (!hostEl) return;
  const prefersDark = Boolean(window.matchMedia?.('(prefers-color-scheme: dark)').matches);
  hostEl.dataset.theme = resolveEffectiveTheme(themeMode, prefersDark);
}

try {
  window.matchMedia?.('(prefers-color-scheme: dark)').addEventListener?.('change', syncHostTheme);
  chrome.storage?.local?.get(SETTINGS_KEY).then((raw) => {
    const settings = raw[SETTINGS_KEY] as Partial<ExtensionSettings> | undefined;
    if (settings && typeof settings.popoverEnabled === 'boolean') {
      popoverEnabled = settings.popoverEnabled;
    }
    if (settings?.theme) {
      themeMode = settings.theme;
      syncHostTheme();
    }
  });
  chrome.storage?.onChanged?.addListener((changes, area) => {
    if (area === 'local' && changes[SETTINGS_KEY]) {
      const next = changes[SETTINGS_KEY].newValue as Partial<ExtensionSettings> | undefined;
      if (next && typeof next.popoverEnabled === 'boolean') {
        popoverEnabled = next.popoverEnabled;
        if (!popoverEnabled) closeWidget();
      }
      if (next?.theme) {
        themeMode = next.theme;
        syncHostTheme();
      }
    }
  });
} catch {
  // ignore in restricted contexts
}

function getDomSignature(): string {
  const len = document.body?.innerText?.length ?? 0;
  const sample = (document.body?.innerText ?? '').slice(0, 120);
  return `${location.href}|${len}|${sample.length}`;
}

function extractSectionsFromHtml(
  html: string,
  fallbackTitle: string
): { sections: SectionBlock[]; fullText: string } {
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, 'text/html');
  const blocks = Array.from(
    doc.body.querySelectorAll('h1, h2, h3, p, li, blockquote, pre')
  );

  const sections: SectionBlock[] = [];
  let currentHeading = fallbackTitle || 'Article';
  let currentLines: string[] = [];
  let secIdx = 0;

  const flush = () => {
    const text = normalizeWhitespace(currentLines.join('\n\n'));
    if (text.length > 0) {
      sections.push({
        sectionId: `sec-${secIdx++}`,
        label: currentHeading,
        text,
      });
    }
    currentLines = [];
  };

  for (const el of blocks) {
    const tag = el.tagName.toLowerCase();
    const text = (el.textContent || '').trim();
    if (!text) continue;
    if (tag === 'h1' || tag === 'h2' || tag === 'h3') {
      flush();
      currentHeading = text.slice(0, 90);
    } else if (tag === 'li') {
      currentLines.push(`- ${text}`);
    } else {
      currentLines.push(text);
    }
  }
  flush();

  if (sections.length === 0) {
    const plain = normalizeWhitespace(doc.body.textContent || '');
    if (plain) {
      sections.push({
        sectionId: 'sec-0',
        label: fallbackTitle || 'Article',
        text: plain,
      });
    }
  }

  const fullText = sections
    .map((s) => `## ${s.label}\n\n${s.text}`)
    .join('\n\n');

  return { sections, fullText };
}

function ensurePageExtracted(): ExtractedPageCache {
  const sig = getDomSignature();
  if (cachedPage && cachedPage.url === location.href && cachedPage.signature === sig) {
    return cachedPage;
  }

  let title = document.title || location.hostname;
  let sections: SectionBlock[] = [];
  let fullText = '';

  try {
    const clone = document.cloneNode(true) as Document;
    const reader = new Readability(clone);
    const article = reader.parse();
    if (article?.content && (article.textContent?.length ?? 0) > 200) {
      title = article.title || title;
      const extracted = extractSectionsFromHtml(article.content, title);
      sections = extracted.sections;
      fullText = extracted.fullText;
    }
  } catch {
    // fallback below
  }

  if (sections.length === 0) {
    const root =
      document.querySelector('article') ||
      document.querySelector('main') ||
      document.body;
    const extracted = extractSectionsFromHtml(root?.innerHTML || '', title);
    sections = extracted.sections;
    fullText = extracted.fullText;
  }

  const chunks = chunkSections(sections);
  cachedPage = { url: location.href, signature: sig, title, fullText, sections, chunks };
  return cachedPage;
}

function getDeepSelectionText(): string {
  const mainSel = (window.getSelection()?.toString() || '').trim();
  if (mainSel) return mainSel;

  const checkRoot = (root: Document | ShadowRoot): string => {
    const anyRoot = root as ShadowRoot & { getSelection?: () => Selection | null };
    const s = anyRoot.getSelection?.()?.toString().trim();
    if (s) return s;
    const all = root.querySelectorAll('*');
    for (let i = 0; i < all.length; i++) {
      const sr = (all[i] as HTMLElement).shadowRoot;
      if (sr) {
        const hit = checkRoot(sr);
        if (hit) return hit;
      }
    }
    return '';
  };

  try {
    return checkRoot(document);
  } catch {
    return '';
  }
}

interface AnchorInfo {
  selectedText: string;
  surroundingContext: string;
  chapterOrPage: string;
  anchorIndex: number;
}

function getSelectionAnchorInfo(): AnchorInfo {
  const sel = window.getSelection();
  const selectedText = getDeepSelectionText();
  let chapterOrPage = '';
  let surroundingContext = selectedText;

  if (sel && sel.rangeCount > 0) {
    const range = sel.getRangeAt(0);
    let node: Node | null = range.startContainer;
    if (node.nodeType === Node.TEXT_NODE) node = node.parentElement;

    const el = node as HTMLElement | null;
    if (el) {
      const container = el.closest('p, li, blockquote, pre, div, section');
      if (container) {
        const parts: string[] = [];
        const prev = container.previousElementSibling;
        if (prev?.textContent?.trim()) parts.push(prev.textContent.trim().slice(-500));
        if (container.textContent?.trim()) parts.push(container.textContent.trim().slice(0, 1200));
        const next = container.nextElementSibling;
        if (next?.textContent?.trim()) parts.push(next.textContent.trim().slice(0, 500));
        if (parts.length > 0) surroundingContext = parts.join('\n\n');
      }

      let cursor: Element | null = el;
      while (cursor && !chapterOrPage) {
        let sib: Element | null = cursor.previousElementSibling;
        while (sib) {
          if (/^H[1-3]$/.test(sib.tagName) && sib.textContent?.trim()) {
            chapterOrPage = sib.textContent.trim().slice(0, 80);
            break;
          }
          const innerHeading = sib.querySelector?.('h1, h2, h3');
          if (innerHeading?.textContent?.trim()) {
            chapterOrPage = innerHeading.textContent.trim().slice(0, 80);
            break;
          }
          sib = sib.previousElementSibling;
        }
        cursor = cursor.parentElement;
      }
    }
  }

  const page = ensurePageExtracted();
  const anchorIndex = selectedText ? findBestChunkIndex(page.chunks, selectedText) : 0;
  if (!chapterOrPage && page.chunks[anchorIndex]) {
    chapterOrPage = page.chunks[anchorIndex].label;
  }

  return {
    selectedText,
    surroundingContext,
    chapterOrPage: chapterOrPage || 'Article',
    anchorIndex,
  };
}

// --- RPC listener for Side Panel & background tool loop ---
if (!alreadyLoaded) {
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === 'GET_PAGE_CONTEXT') {
      const page = ensurePageExtracted();
      const anchor = getSelectionAnchorInfo();
      sendResponse({
        sourceType: 'web',
        title: page.title,
        url: page.url,
        chapterOrPage: anchor.chapterOrPage,
        selectedText: anchor.selectedText,
        surroundingContext: anchor.surroundingContext,
        anchorIndex: anchor.anchorIndex,
        totalLength: page.fullText.length,
      });
      return true;
    }

    if (message?.type === 'GET_FULL_ARTICLE') {
      const page = ensurePageExtracted();
      sendResponse({
        title: page.title,
        url: page.url,
        fullText: page.fullText,
        length: page.fullText.length,
      });
      return true;
    }

    if (message?.type === 'DOC_PREV_CONTEXT') {
      const page = ensurePageExtracted();
      const units = Math.max(1, Math.min(4, Number(message.units ?? 2) || 2));
      const anchorIdx = Math.max(
        0,
        Math.min(page.chunks.length - 1, Number(message.anchorIndex ?? 0))
      );
      const start = Math.max(0, anchorIdx - units);
      const slice = page.chunks.slice(start, anchorIdx);
      sendResponse({
        label: slice.length > 0 ? slice[slice.length - 1].label : 'Start of article',
        text: slice.map((c) => `[${c.label}]\n${c.text}`).join('\n\n'),
      });
      return true;
    }

    if (message?.type === 'DOC_SEARCH') {
      const page = ensurePageExtracted();
      const hits = searchChunksBM25(page.chunks, String(message.query ?? ''), {
        scope: message.scope === 'all' ? 'all' : 'backward',
        anchorIndex: Number(message.anchorIndex ?? page.chunks.length - 1),
        topK: Number(message.topK ?? 4),
      });
      sendResponse({ hits });
      return true;
    }

    if (message?.type === 'DOC_READ_SECTION') {
      const page = ensurePageExtracted();
      const id = String(message.idOrPage ?? '').trim();
      const secIdx = page.sections.findIndex(
        (s) => s.sectionId === id || s.label.toLowerCase().includes(id.toLowerCase())
      );
      if (secIdx >= 0) {
        const radius = Math.max(0, Math.min(2, Number(message.radius ?? 0) || 0));
        const slice = page.sections.slice(Math.max(0, secIdx - radius), secIdx + radius + 1);
        sendResponse({
          label: slice.map((s) => s.label).join(' / '),
          text: slice
            .map((s) => `## ${s.label}\n${s.text}`)
            .join('\n\n')
            .slice(0, 6000),
        });
      } else {
        sendResponse({ label: id, text: '' });
      }
      return true;
    }

    return false;
  });
}

// --- Safe XSS-free Mini-Markdown Renderer ---
function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderInlineMd(escaped: string): string {
  return escaped
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*\n]+)\*/g, '<em>$1</em>');
}

function renderSafeMarkdown(md: string): string {
  if (!md) return '';
  const blocks: string[] = [];
  const escapedAll = escapeHtml(md.replace(/\r\n/g, '\n'));
  const segments = escapedAll.split(/```(?:[a-zA-Z0-9_-]+)?\n([\s\S]*?)```/g);

  for (let i = 0; i < segments.length; i++) {
    if (i % 2 === 1) {
      blocks.push(`<pre><code>${segments[i]}</code></pre>`);
      continue;
    }
    const paras = segments[i].split(/\n{2,}/);
    for (const p of paras) {
      const trimmed = p.trim();
      if (!trimmed) continue;
      if (/^#{1,4}\s+/.test(trimmed)) {
        const clean = trimmed.replace(/^#{1,4}\s+/, '');
        blocks.push(`<h4>${renderInlineMd(clean)}</h4>`);
      } else if (/^&gt;\s?/.test(trimmed)) {
        const clean = trimmed.replace(/^&gt;\s?/gm, '');
        blocks.push(`<blockquote>${renderInlineMd(clean).replace(/\n/g, '<br>')}</blockquote>`);
      } else if (/^(?:[-*]|\d+\.)\s+/m.test(trimmed)) {
        const items = trimmed
          .split('\n')
          .map((l) => l.trim())
          .filter(Boolean)
          .map((l) => `<li>${renderInlineMd(l.replace(/^(?:[-*]|\d+\.)\s+/, ''))}</li>`)
          .join('');
        blocks.push(`<ul>${items}</ul>`);
      } else {
        blocks.push(`<p>${renderInlineMd(trimmed).replace(/\n/g, '<br>')}</p>`);
      }
    }
  }
  return blocks.join('');
}

// --- Shadow DOM Inline Study Widget (Bar -> Expanded Card <-> Smart Pill) ---
type WidgetMode = 'hidden' | 'bar' | 'card' | 'idea' | 'pill';

interface InlineTurn {
  role: 'user' | 'assistant';
  content: string;
  traces?: ToolTraceEvent[];
}

const AUTO_COLLAPSE_MS = 15_000;

let hostEl: HTMLDivElement | null = null;
let shadowRoot: ShadowRoot | null = null;
let rootEl: HTMLDivElement | null = null;

let mode: WidgetMode = 'hidden';
let activeAnchor: AnchorInfo | null = null;
let activeAction: 'explain' | 'summarize' | 'ask' = 'explain';
let activeSourceId: string | undefined;
let activeHistoryId: string | undefined;
let activeProfileName = '';
let turns: InlineTurn[] = [];
let quizDrafts: QuizDraft[] = [];
let isLoading = false;
let errorText = '';
let missingKeyError = false;
let savedState: 'idle' | 'saving' | 'saved' = 'idle';
let copiedState = false;
let ideaStatus: IdeaStatus = 'revisit';
let ideaDays = 7;
let ideaTitleDraft = '';
let ideaBodyDraft = '';
let ideaTagsDraft = '';
let ideaSavedMsg = '';
let pillLabel = 'Study Note';

let cardPos: { top: number; left: number } | null = null;
let isHovering = false;
let isInputFocused = false;
let collapseTimer: number | null = null;
let dragging: { dx: number; dy: number } | null = null;
let justFinishedDrag = false;

function clearCollapseTimer(): void {
  if (collapseTimer !== null) {
    window.clearTimeout(collapseTimer);
    collapseTimer = null;
  }
}

function scheduleAutoCollapse(): void {
  clearCollapseTimer();
  if (mode !== 'card' && mode !== 'idea') return;
  if (isLoading || isHovering || isInputFocused) return;
  collapseTimer = window.setTimeout(() => {
    if (mode === 'card' || mode === 'idea') {
      mode = 'pill';
      render();
    }
  }, AUTO_COLLAPSE_MS);
}

function clampCardPosition(top: number, left: number): { top: number; left: number } {
  const width = 368;
  const maxLeft = Math.max(12, window.innerWidth - width - 12);
  const maxTop = Math.max(12, window.innerHeight - 180);
  return {
    top: Math.max(12, Math.min(maxTop, top)),
    left: Math.max(12, Math.min(maxLeft, left)),
  };
}

function ensureWidget(): void {
  if (hostEl) return;
  hostEl = document.createElement('div');
  hostEl.id = 'study-companion-popover-host';
  hostEl.style.cssText =
    'position:fixed;top:0;left:0;width:0;height:0;z-index:2147483647;pointer-events:none;';
  shadowRoot = hostEl.attachShadow({ mode: 'open' });

  const style = document.createElement('style');
  style.textContent = `
    :host { all: initial; }
    * { box-sizing: border-box; font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
    .sc-wrap { position: fixed; pointer-events: auto; color: #1f1e1c; font-size: 12.5px; line-height: 1.55; }
    .sc-bar {
      display: flex; flex-direction: column; gap: 6px;
      background: #fdfcf9; border: 1px solid #e5dfd5; border-radius: 10px;
      padding: 7px; box-shadow: 0 10px 28px rgba(31,30,28,.14);
      min-width: 262px; max-width: 310px;
    }
    .sc-row { display: flex; align-items: center; gap: 5px; }
    .sc-btn {
      appearance: none; border: 1px solid #e5dfd5; background: #f8f5ef;
      color: #1f1e1c; border-radius: 6px; padding: 5px 9px;
      font-size: 11.5px; font-weight: 500; cursor: pointer;
      white-space: nowrap; transition: background .12s, border-color .12s, color .12s;
    }
    .sc-btn:hover { background: #f3ece4; border-color: #8c4a32; color: #8c4a32; }
    .sc-btn:disabled { opacity: .5; cursor: not-allowed; }
    .sc-btn-primary { background: #8c4a32; border-color: #8c4a32; color: #fdfcf9; font-weight: 600; }
    .sc-btn-primary:hover { background: #733b26; border-color: #733b26; color: #fdfcf9; }
    .sc-btn-idea { background: #f3ece4; border-color: #d6cec2; color: #573828; }
    .sc-btn-idea:hover { background: #eadfd2; border-color: #8c4a32; color: #573828; }
    .sc-icon-btn {
      appearance: none; border: none; background: transparent; color: #665f56;
      width: 24px; height: 24px; border-radius: 6px; cursor: pointer;
      display: inline-flex; align-items: center; justify-content: center; font-size: 14px; font-weight: 500;
    }
    .sc-icon-btn:hover { background: #efe9df; color: #1f1e1c; }
    .sc-input, .sc-textarea {
      width: 100%; border: 1px solid #ded7cb; border-radius: 6px;
      padding: 6px 8px; font-size: 12px; background: #fdfcf9; color: #1f1e1c; outline: none;
    }
    .sc-input::placeholder, .sc-textarea::placeholder { color: #7a7267; }
    .sc-input:focus, .sc-textarea:focus { border-color: #8c4a32; }
    .sc-textarea { resize: vertical; min-height: 70px; font-family: inherit; }

    /* Expanded inline margin card (Light Editorial) */
    .sc-card {
      width: 368px; max-width: calc(100vw - 24px); max-height: 460px;
      display: flex; flex-direction: column;
      background: #f8f5ef; border: 1px solid #e5dfd5; border-radius: 12px;
      box-shadow: 0 18px 46px rgba(31,30,28,.18), 0 0 0 1px rgba(31,30,28,.04);
      overflow: hidden;
    }
    .sc-card-head {
      display: flex; align-items: center; justify-content: space-between; gap: 6px;
      background: #fdfcf9; border-bottom: 1px solid #e5dfd5;
      padding: 8px 10px 8px 12px; cursor: grab; user-select: none;
    }
    .sc-card-head:active { cursor: grabbing; }
    .sc-card-title { display: flex; align-items: center; gap: 6px; min-width: 0; font-size: 12px; font-weight: 600; color: #1f1e1c; letter-spacing: 0.01em; }
    .sc-badge { font-size: 10px; font-weight: 500; color: #665f56; background: #f3ece4; border: 1px solid #e5dfd5; border-radius: 99px; padding: 1px 6px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 120px; }
    .sc-card-body { flex: 1; overflow-y: auto; padding: 11px 13px; display: flex; flex-direction: column; gap: 9px; }
    .sc-excerpt {
      font-family: Georgia, "Iowan Old Style", ui-serif, serif; font-size: 11.5px; line-height: 1.48; color: #4d4740;
      background: transparent; border-left: 2px solid #8c4a32; border-radius: 0;
      padding: 2px 0 2px 9px; flex-shrink: 0;
    }
    .sc-excerpt > span {
      display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
    }
    .sc-turn-user {
      align-self: flex-end; background: #1f1e1c; color: #f8f5ef;
      border-radius: 8px 8px 2px 8px; padding: 5px 9px; font-size: 12px; max-width: 85%;
    }
    .sc-answer {
      background: transparent; border: none; border-left: 2px solid #d6cec2; border-radius: 0;
      padding: 2px 0 2px 10px; font-size: 12.5px; color: #1f1e1c; line-height: 1.6;
    }
    .sc-answer p { margin: 0 0 6px; }
    .sc-answer p:last-child { margin-bottom: 0; }
    .sc-answer h4 { margin: 6px 0 3px; font-size: 12.5px; font-weight: 600; color: #1f1e1c; font-family: Georgia, ui-serif, serif; }
    .sc-answer ul { margin: 4px 0 6px 16px; padding: 0; }
    .sc-answer li { margin-bottom: 2px; }
    .sc-answer code { font-family: ui-monospace, monospace; font-size: 11px; background: #efe9df; padding: 1px 4px; border-radius: 4px; }
    .sc-answer pre { background: #1f1e1c; color: #f8f5ef; padding: 7px 9px; border-radius: 7px; overflow-x: auto; font-size: 11px; margin: 5px 0; }
    .sc-answer pre code { background: transparent; color: inherit; padding: 0; }
    .sc-answer blockquote { margin: 4px 0; padding-left: 8px; border-left: 2px solid #8c4a32; color: #57524c; font-family: Georgia, serif; }
    .sc-trace { font-size: 10.5px; color: #665f56; background: #f3ece4; border-radius: 5px; padding: 3px 7px; margin-bottom: 5px; }
    .sc-sealed {
      display: flex; align-items: center; gap: 6px;
      background: transparent; border-top: 1px solid #e5dfd5; border-radius: 0;
      padding: 7px 0 0; font-size: 11px; color: #665f56; font-weight: 500;
    }
    .sc-error {
      background: #fdf2f2; border: 1px solid #f5c6cb; color: #842029;
      border-radius: 7px; padding: 8px 10px; font-size: 12px; display: flex; flex-direction: column; gap: 6px;
    }
    .sc-loading { display: flex; align-items: center; gap: 8px; color: #665f56; font-size: 12px; padding: 8px 2px; }
    .sc-dot { width: 7px; height: 7px; border-radius: 50%; background: #8c4a32; animation: sc-pulse 1s infinite ease-in-out; }
    @keyframes sc-pulse { 0%,100% { opacity: .3; transform: scale(.85); } 50% { opacity: 1; transform: scale(1.1); } }
    .sc-card-foot {
      background: #fdfcf9; border-top: 1px solid #e5dfd5;
      padding: 8px 10px; display: flex; flex-direction: column; gap: 6px;
    }
    .sc-meta { font-size: 10.5px; color: #7a7267; }
    .sc-preset-active { background: #8c4a32 !important; border-color: #8c4a32 !important; color: #fdfcf9 !important; }

    /* Compact minimized floating pill */
    .sc-pill {
      position: fixed; right: 20px; bottom: 20px; pointer-events: auto;
      display: inline-flex; align-items: center; gap: 8px;
      background: #1f1e1c; color: #f8f5ef; border: 1px solid #35322e;
      border-radius: 999px; padding: 7px 10px 7px 14px;
      font-size: 12px; font-weight: 500; cursor: pointer;
      box-shadow: 0 10px 26px rgba(31,30,28,.28);
      transition: transform .15s, background .15s;
    }
    .sc-pill:hover { background: #2e2c28; transform: translateY(-1px); }
    .sc-pill-x {
      background: rgba(255,255,255,.15); border: none; color: #f8f5ef;
      width: 18px; height: 18px; border-radius: 50%; cursor: pointer;
      display: inline-flex; align-items: center; justify-content: center; font-size: 12px;
    }
    .sc-pill-x:hover { background: rgba(255,255,255,.28); }

    /* Option B — Crisp Minimal Dark Mode for Shadow DOM floating widget */
    :host([data-theme="dark"]) .sc-wrap { color: #e6e7eb; }
    :host([data-theme="dark"]) .sc-bar { background: #1c1d21; border-color: #2b2d33; box-shadow: 0 12px 34px rgba(0,0,0,.55); }
    :host([data-theme="dark"]) .sc-card { background: #141517; border-color: #2b2d33; box-shadow: 0 18px 48px rgba(0,0,0,.62); }
    :host([data-theme="dark"]) .sc-card-head,
    :host([data-theme="dark"]) .sc-card-foot { background: #1c1d21; border-color: #2b2d33; }
    :host([data-theme="dark"]) .sc-card-title { color: #f4f4f5; }
    :host([data-theme="dark"]) .sc-badge { background: #282a31; border-color: #343740; color: #d4d6dc; }
    :host([data-theme="dark"]) .sc-btn { background: #212328; border-color: #343740; color: #e6e7eb; }
    :host([data-theme="dark"]) .sc-btn:hover { background: #2b2e36; border-color: #525663; color: #ffffff; }
    :host([data-theme="dark"]) .sc-btn-primary { background: #f4f4f5; border-color: #f4f4f5; color: #141517; }
    :host([data-theme="dark"]) .sc-btn-primary:hover { background: #e4e4e7; border-color: #e4e4e7; color: #141517; }
    :host([data-theme="dark"]) .sc-btn-idea { background: #212328; border-color: #343740; color: #e6e7eb; }
    :host([data-theme="dark"]) .sc-icon-btn { color: #9a9ca6; }
    :host([data-theme="dark"]) .sc-icon-btn:hover { background: #282a31; color: #f8f9fa; }
    :host([data-theme="dark"]) .sc-input,
    :host([data-theme="dark"]) .sc-textarea { background: #16171a; border-color: #343740; color: #f4f4f5; }
    :host([data-theme="dark"]) .sc-input::placeholder,
    :host([data-theme="dark"]) .sc-textarea::placeholder { color: #7c7f8c; }
    :host([data-theme="dark"]) .sc-excerpt { color: #d4d6dc; border-left-color: #7c7f8c; }
    :host([data-theme="dark"]) .sc-answer { color: #e6e7eb; border-left-color: #3a3d46; }
    :host([data-theme="dark"]) .sc-answer h4 { color: #f8f9fa; }
    :host([data-theme="dark"]) .sc-answer code { background: #282a31; color: #e6e7eb; }
    :host([data-theme="dark"]) .sc-answer blockquote { color: #9a9ca6; border-left-color: #6b7280; }
    :host([data-theme="dark"]) .sc-trace { background: #212328; color: #9a9ca6; }
    :host([data-theme="dark"]) .sc-sealed { border-top-color: #2b2d33; color: #9a9ca6; }
    :host([data-theme="dark"]) .sc-error { background: rgba(225,29,72,.16); border-color: rgba(244,63,94,.35); color: #fda4af; }
    :host([data-theme="dark"]) .sc-loading { color: #9a9ca6; }
    :host([data-theme="dark"]) .sc-dot { background: #f4f4f5; }
    :host([data-theme="dark"]) .sc-meta { color: #828591; }
    :host([data-theme="dark"]) .sc-turn-user { background: #2c2f37; color: #f4f4f5; }
    :host([data-theme="dark"]) .sc-preset-active { background: #f4f4f5 !important; border-color: #f4f4f5 !important; color: #141517 !important; }
    :host([data-theme="dark"]) .sc-pill { background: #f4f4f5; color: #141517; border-color: #d4d6dc; box-shadow: 0 10px 28px rgba(0,0,0,.45); }
    :host([data-theme="dark"]) .sc-pill-x { background: rgba(20,21,23,.14); color: #141517; }
  `;
  shadowRoot.appendChild(style);

  rootEl = document.createElement('div');
  shadowRoot.appendChild(rootEl);
  document.documentElement.appendChild(hostEl);
  syncHostTheme();

  // Track drag across window
  document.addEventListener('mousemove', (e) => {
    if (!dragging || !cardPos) return;
    cardPos = clampCardPosition(e.clientY - dragging.dy, e.clientX - dragging.dx);
    const wrap = rootEl?.querySelector('.sc-wrap') as HTMLDivElement | null;
    if (wrap) {
      wrap.style.top = `${cardPos.top}px`;
      wrap.style.left = `${cardPos.left}px`;
    }
  });
  document.addEventListener('mouseup', () => {
    if (dragging) {
      justFinishedDrag = true;
      window.setTimeout(() => {
        justFinishedDrag = false;
      }, 80);
    }
    dragging = null;
  });
}

function closeWidget(): void {
  clearCollapseTimer();
  mode = 'hidden';
  isHovering = false;
  isInputFocused = false;
  if (hostEl) hostEl.dataset.mode = 'hidden';
  if (rootEl) rootEl.innerHTML = '';
}

function minimizeToPill(): void {
  clearCollapseTimer();
  mode = 'pill';
  isHovering = false;
  isInputFocused = false;
  render();
}

function openInSidePanel(): void {
  if (!activeAnchor) return;
  const page = ensurePageExtracted();
  const pending: PendingStudyAction = {
    id: makeId('act'),
    sourceType: 'web',
    sourceId: activeSourceId,
    title: page.title,
    url: page.url,
    chapterOrPage: activeAnchor.chapterOrPage,
    selectedText: activeAnchor.selectedText,
    surroundingContext: activeAnchor.surroundingContext,
    anchorIndex: activeAnchor.anchorIndex,
    action: activeAction,
    createdAt: Date.now(),
  };
  const storage = chrome.storage?.session || chrome.storage?.local;
  void storage?.set({ [PENDING_ACTION_KEY]: pending });
  chrome.runtime.sendMessage({ type: 'OPEN_SIDE_PANEL' });
}

async function runInlineAction(
  action: 'explain' | 'summarize' | 'ask',
  question?: string
): Promise<void> {
  if (!activeAnchor?.selectedText) return;
  clearCollapseTimer();
  const page = ensurePageExtracted();
  activeAction = action;
  errorText = '';
  missingKeyError = false;
  savedState = 'idle';
  copiedState = false;
  pillLabel = isLoading
    ? 'Thinking…'
    : action === 'explain'
      ? 'Explanation ready'
      : action === 'summarize'
        ? 'Summary ready'
        : 'Answer ready';

  if (action === 'explain' || action === 'summarize') {
    turns = [];
    quizDrafts = [];
    activeSourceId = undefined;
    activeHistoryId = undefined;
  } else if (question) {
    turns = [...turns, { role: 'user', content: question }];
  }

  mode = 'card';
  isLoading = true;
  pillLabel = 'Thinking…';
  render();

  try {
    const res = (await chrome.runtime.sendMessage({
      type: 'INLINE_STUDY_ACTION',
      payload: {
        action,
        title: page.title,
        url: page.url,
        chapterOrPage: activeAnchor.chapterOrPage,
        selectedText: activeAnchor.selectedText,
        surroundingContext: activeAnchor.surroundingContext,
        anchorIndex: activeAnchor.anchorIndex,
        question,
        history: turns.slice(-11).map((t) => ({ role: t.role, content: t.content })),
        historyId: activeHistoryId,
      },
    })) as
      | {
          ok: boolean;
          answer?: string;
          traces?: ToolTraceEvent[];
          quizDrafts?: QuizDraft[];
          profileName?: string;
          sourceId?: string;
          historyId?: string;
          error?: string;
          missingKey?: boolean;
        }
      | undefined;

    isLoading = false;
    if (!res?.ok) {
      errorText = res?.error || 'Could not reach the background worker. Try reloading the extension.';
      missingKeyError = Boolean(res?.missingKey);
      pillLabel = 'Needs attention';
      render();
      scheduleAutoCollapse();
      return;
    }

    activeProfileName = res.profileName || '';
    activeSourceId = res.sourceId;
    if (res.historyId) activeHistoryId = res.historyId;
    turns = [
      ...turns,
      { role: 'assistant', content: res.answer || '', traces: res.traces ?? [] },
    ];
    if (res.quizDrafts && res.quizDrafts.length > 0) {
      quizDrafts = res.quizDrafts;
    }
    pillLabel =
      action === 'explain'
        ? 'Explanation ready'
        : action === 'summarize'
          ? 'Summary ready'
          : 'Answer ready';
    render();
    scheduleAutoCollapse();
  } catch (err) {
    isLoading = false;
    errorText = err instanceof Error ? err.message : String(err);
    pillLabel = 'Error';
    render();
    scheduleAutoCollapse();
  }
}

async function handleSaveInlineNote(): Promise<void> {
  if (!activeAnchor) return;
  const lastAssistant = [...turns].reverse().find((t) => t.role === 'assistant');
  if (!lastAssistant?.content) return;
  const page = ensurePageExtracted();
  savedState = 'saving';
  render();
  try {
    await chrome.runtime.sendMessage({
      type: 'INLINE_SAVE_NOTE',
      payload: {
        sourceId: activeSourceId,
        historyId: activeHistoryId,
        title: page.title,
        url: page.url,
        chapterOrPage: activeAnchor.chapterOrPage,
        selectedText: activeAnchor.selectedText,
        aiResponse: lastAssistant.content,
        actionType: activeAction === 'ask' ? 'qa' : activeAction,
        quizDrafts,
      },
    });
    savedState = 'saved';
    pillLabel = 'Note saved';
  } catch {
    savedState = 'idle';
  }
  render();
  scheduleAutoCollapse();
}

function attachHoverAndFocusGuards(el: HTMLElement): void {
  el.addEventListener('mouseenter', () => {
    isHovering = true;
    clearCollapseTimer();
  });
  el.addEventListener('mouseleave', () => {
    isHovering = false;
    scheduleAutoCollapse();
  });
  el.addEventListener('mousemove', () => {
    if (!isHovering) isHovering = true;
    clearCollapseTimer();
  });
  el.addEventListener('focusin', () => {
    isInputFocused = true;
    clearCollapseTimer();
  });
  el.addEventListener('focusout', () => {
    isInputFocused = false;
    scheduleAutoCollapse();
  });
}

function render(): void {
  ensureWidget();
  if (!rootEl || !hostEl) return;
  hostEl.dataset.mode = mode;

  if (mode === 'hidden') {
    rootEl.innerHTML = '';
    return;
  }

  if (mode === 'pill') {
    rootEl.innerHTML = `
      <div class="sc-pill" data-role="pill" title="Click to reopen Sidenote">
        <span>${escapeHtml(pillLabel)}</span>
        <button type="button" class="sc-pill-x" data-role="pill-close" aria-label="Dismiss" title="Dismiss note">×</button>
      </div>
    `;
    const pill = rootEl.querySelector('[data-role="pill"]') as HTMLElement;
    pill.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).dataset.role === 'pill-close') {
        e.stopPropagation();
        closeWidget();
        return;
      }
      mode = turns.length > 0 || errorText || isLoading ? 'card' : 'idea';
      render();
      scheduleAutoCollapse();
    });
    return;
  }

  const pos = cardPos ?? clampCardPosition(80, window.innerWidth - 390);
  cardPos = pos;

  if (mode === 'bar') {
    rootEl.innerHTML = `
      <div class="sc-wrap" style="top:${pos.top}px;left:${pos.left}px;">
        <div class="sc-bar">
          <div class="sc-row">
            <button type="button" class="sc-btn sc-btn-primary" data-act="explain">Explain</button>
            <button type="button" class="sc-btn" data-act="summarize">Summarize</button>
            <button type="button" class="sc-btn sc-btn-idea" data-act="idea">Idea</button>
            <button type="button" class="sc-icon-btn" style="margin-left:auto" data-act="close" aria-label="Close">×</button>
          </div>
          <form class="sc-row" data-role="ask-form">
            <input class="sc-input" type="text" placeholder="Ask about this passage…" />
            <button type="submit" class="sc-btn">Ask</button>
          </form>
        </div>
      </div>
    `;
    rootEl.querySelector('[data-act="explain"]')?.addEventListener('click', () => void runInlineAction('explain'));
    rootEl.querySelector('[data-act="summarize"]')?.addEventListener('click', () => void runInlineAction('summarize'));
    rootEl.querySelector('[data-act="idea"]')?.addEventListener('click', () => {
      ideaSavedMsg = '';
      ideaTitleDraft = '';
      ideaBodyDraft = '';
      ideaTagsDraft = '';
      mode = 'idea';
      render();
      scheduleAutoCollapse();
    });
    rootEl.querySelector('[data-act="close"]')?.addEventListener('click', closeWidget);
    const form = rootEl.querySelector('[data-role="ask-form"]') as HTMLFormElement;
    const inp = rootEl.querySelector('.sc-input') as HTMLInputElement;
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const q = inp.value.trim();
      if (!q) return;
      void runInlineAction('ask', q);
    });
    return;
  }

  if (mode === 'idea') {
    rootEl.innerHTML = `
      <div class="sc-wrap" style="top:${pos.top}px;left:${pos.left}px;">
        <div class="sc-card" data-role="card">
          <div class="sc-card-head" data-role="drag-handle">
            <div class="sc-card-title">Quick idea</div>
            <div class="sc-row">
              <button type="button" class="sc-icon-btn" data-act="min" title="Minimize to pill" aria-label="Minimize">—</button>
              <button type="button" class="sc-icon-btn" data-act="close" title="Close" aria-label="Close">×</button>
            </div>
          </div>
          <form class="sc-card-body" data-role="idea-form">
            ${activeAnchor?.selectedText ? `<div class="sc-excerpt"><span>${escapeHtml(activeAnchor.selectedText.slice(0, 220))}</span></div>` : ''}
            <input class="sc-input" data-field="title" placeholder="Headline (optional)" value="${escapeHtml(ideaTitleDraft)}" />
            <textarea class="sc-textarea" data-field="body" placeholder="Capture your thought or connection…">${escapeHtml(ideaBodyDraft)}</textarea>
            <input class="sc-input" data-field="tags" placeholder="Tags (comma-separated)" value="${escapeHtml(ideaTagsDraft)}" />
            <div class="sc-row" style="flex-wrap:wrap">
              <button type="button" class="sc-btn ${ideaStatus === 'inbox' ? 'sc-preset-active' : ''}" data-snooze="inbox">Inbox</button>
              <button type="button" class="sc-btn ${ideaStatus === 'revisit' && ideaDays === 1 ? 'sc-preset-active' : ''}" data-snooze="1">Tomorrow</button>
              <button type="button" class="sc-btn ${ideaStatus === 'revisit' && ideaDays === 7 ? 'sc-preset-active' : ''}" data-snooze="7">Next week</button>
              <button type="button" class="sc-btn ${ideaStatus === 'revisit' && ideaDays === 30 ? 'sc-preset-active' : ''}" data-snooze="30">Next month</button>
            </div>
            ${ideaSavedMsg ? `<div class="sc-sealed">✓ ${escapeHtml(ideaSavedMsg)}</div>` : ''}
            <div class="sc-row" style="justify-content:flex-end;margin-top:4px;">
              <button type="submit" class="sc-btn sc-btn-primary">Save Idea</button>
            </div>
          </form>
        </div>
      </div>
    `;
    const card = rootEl.querySelector('[data-role="card"]') as HTMLElement;
    attachHoverAndFocusGuards(card);
    bindCardHeaderActions(card);

    const form = rootEl.querySelector('[data-role="idea-form"]') as HTMLFormElement;
    const titleEl = form.querySelector('[data-field="title"]') as HTMLInputElement;
    const bodyEl = form.querySelector('[data-field="body"]') as HTMLTextAreaElement;
    const tagsEl = form.querySelector('[data-field="tags"]') as HTMLInputElement;
    titleEl.addEventListener('input', () => { ideaTitleDraft = titleEl.value; });
    bodyEl.addEventListener('input', () => { ideaBodyDraft = bodyEl.value; });
    tagsEl.addEventListener('input', () => { ideaTagsDraft = tagsEl.value; });

    rootEl.querySelectorAll('[data-snooze]').forEach((btn) => {
      btn.addEventListener('click', () => {
        ideaTitleDraft = titleEl.value;
        ideaBodyDraft = bodyEl.value;
        ideaTagsDraft = tagsEl.value;
        const val = (btn as HTMLElement).dataset.snooze;
        if (val === 'inbox') ideaStatus = 'inbox';
        else {
          ideaStatus = 'revisit';
          ideaDays = Number(val || 7);
        }
        render();
      });
    });

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const title = titleEl.value.trim();
      const body = bodyEl.value.trim();
      const tagsRaw = tagsEl.value;
      if (!title && !body) return;
      const page = ensurePageExtracted();
      await chrome.runtime.sendMessage({
        type: 'INLINE_SAVE_IDEA',
        payload: {
          title: title || body.slice(0, 60),
          body: body || title,
          tags: tagsRaw.split(',').map((t) => t.trim().replace(/^#/, '')).filter(Boolean),
          sourceTitle: page.title,
          chapterOrPage: activeAnchor?.chapterOrPage,
          linkedExcerpt: activeAnchor?.selectedText?.slice(0, 320),
          status: ideaStatus,
          revisitAt: ideaStatus === 'revisit' ? Date.now() + ideaDays * 86_400_000 : undefined,
        },
      });
      ideaTitleDraft = '';
      ideaBodyDraft = '';
      ideaTagsDraft = '';
      ideaSavedMsg = 'Idea saved to Library → Ideas';
      pillLabel = 'Idea saved';
      render();
      setTimeout(() => {
        if (mode === 'idea' && ideaSavedMsg) minimizeToPill();
      }, 900);
    });
    return;
  }

  // Expanded answer card ('card')
  const titleLabel =
    activeAction === 'explain'
      ? 'Explain'
      : activeAction === 'summarize'
        ? 'Summary'
        : 'Q&A';

  const turnsHtml = turns
    .map((t) => {
      if (t.role === 'user') {
        return `<div class="sc-turn-user">${escapeHtml(t.content)}</div>`;
      }
      const traceHtml =
        t.traces && t.traces.length > 0
          ? `<div class="sc-trace">Used ${t.traces.length} step(s): ${t.traces.map((tr) => escapeHtml(tr.tool)).join(', ')}</div>`
          : '';
      return `<div class="sc-answer">${traceHtml}${renderSafeMarkdown(t.content)}</div>`;
    })
    .join('');

  const sealedCount = quizDrafts.filter((q) => q.kept).length;
  const hasAssistant = turns.some((t) => t.role === 'assistant' && t.content.length > 0);

  rootEl.innerHTML = `
    <div class="sc-wrap" style="top:${pos.top}px;left:${pos.left}px;">
      <div class="sc-card" data-role="card">
        <div class="sc-card-head" data-role="drag-handle">
          <div class="sc-card-title">
            <span>${escapeHtml(titleLabel)}</span>
            ${activeProfileName ? `<span class="sc-badge">${escapeHtml(activeProfileName)}</span>` : ''}
          </div>
          <div class="sc-row">
            <button type="button" class="sc-icon-btn" data-act="panel" title="Open in Side Panel" aria-label="Open in Side Panel">↗</button>
            <button type="button" class="sc-icon-btn" data-act="min" title="Minimize to pill" aria-label="Minimize to pill">—</button>
            <button type="button" class="sc-icon-btn" data-act="close" title="Close" aria-label="Close">×</button>
          </div>
        </div>
        <div class="sc-card-body" data-role="body">
          ${activeAnchor?.selectedText ? `<div class="sc-excerpt"><span>${escapeHtml(activeAnchor.selectedText.slice(0, 260))}</span></div>` : ''}
          ${turnsHtml}
          ${isLoading ? `<div class="sc-loading"><span class="sc-dot"></span><span>Thinking &amp; checking context…</span></div>` : ''}
          ${
            errorText
              ? `<div class="sc-error">
                  <span>${escapeHtml(errorText)}</span>
                  <div class="sc-row">
                    ${missingKeyError ? `<button type="button" class="sc-btn sc-btn-primary" data-act="settings">Open Settings</button>` : ''}
                    <button type="button" class="sc-btn" data-act="retry">Retry</button>
                  </div>
                </div>`
              : ''
          }
          ${
            sealedCount > 0 && !isLoading
              ? `<div class="sc-sealed">${sealedCount} question${sealedCount > 1 ? 's' : ''} saved for review</div>`
              : ''
          }
        </div>
        <div class="sc-card-foot">
          <form class="sc-row" data-role="followup-form">
            <input class="sc-input" type="text" placeholder="Ask follow-up…" ${isLoading ? 'disabled' : ''} />
            <button type="submit" class="sc-btn sc-btn-primary" ${isLoading ? 'disabled' : ''}>Ask</button>
          </form>
          <div class="sc-row" style="justify-content:space-between">
            <div class="sc-row">
              <button type="button" class="sc-btn" data-act="save" ${!hasAssistant || savedState === 'saving' || savedState === 'saved' ? 'disabled' : ''}>
                ${savedState === 'saved' ? '✓ Saved' : savedState === 'saving' ? 'Saving…' : 'Save'}
              </button>
              <button type="button" class="sc-btn" data-act="copy" ${!hasAssistant ? 'disabled' : ''}>
                ${copiedState ? '✓ Copied' : 'Copy'}
              </button>
            </div>
            <span class="sc-meta">${isLoading ? 'Reading context…' : 'Minimizes when idle'}</span>
          </div>
        </div>
      </div>
    </div>
  `;

  const card = rootEl.querySelector('[data-role="card"]') as HTMLElement;
  attachHoverAndFocusGuards(card);
  bindCardHeaderActions(card);

  const body = rootEl.querySelector('[data-role="body"]') as HTMLElement;
  body.scrollTop = body.scrollHeight;

  rootEl.querySelector('[data-act="save"]')?.addEventListener('click', () => void handleSaveInlineNote());
  rootEl.querySelector('[data-act="copy"]')?.addEventListener('click', async () => {
    const last = [...turns].reverse().find((t) => t.role === 'assistant');
    if (!last?.content) return;
    await navigator.clipboard.writeText(last.content).catch(() => {});
    copiedState = true;
    render();
    setTimeout(() => {
      copiedState = false;
      if (mode === 'card') render();
    }, 1400);
  });
  rootEl.querySelector('[data-act="settings"]')?.addEventListener('click', () => {
    chrome.runtime.sendMessage({ type: 'OPEN_LIBRARY', tab: 'settings' });
  });
  rootEl.querySelector('[data-act="retry"]')?.addEventListener('click', () => {
    const lastUser = [...turns].reverse().find((t) => t.role === 'user');
    void runInlineAction(activeAction, lastUser?.content);
  });

  const fuForm = rootEl.querySelector('[data-role="followup-form"]') as HTMLFormElement;
  const fuInp = fuForm.querySelector('.sc-input') as HTMLInputElement;
  fuForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const q = fuInp.value.trim();
    if (!q || isLoading) return;
    void runInlineAction('ask', q);
  });
}

function bindCardHeaderActions(card: HTMLElement): void {
  card.querySelector('[data-act="min"]')?.addEventListener('click', minimizeToPill);
  card.querySelector('[data-act="close"]')?.addEventListener('click', closeWidget);
  card.querySelector('[data-act="panel"]')?.addEventListener('click', openInSidePanel);
  const head = card.querySelector('[data-role="drag-handle"]') as HTMLElement | null;
  head?.addEventListener('mousedown', (e) => {
    if ((e.target as HTMLElement).closest('button')) return;
    if (!cardPos) return;
    dragging = { dx: e.clientX - cardPos.left, dy: e.clientY - cardPos.top };
  });
}

if (!alreadyLoaded) {
  document.addEventListener('mouseup', (e) => {
    if (!popoverEnabled) return;
    if (dragging || justFinishedDrag) return;
    if (hostEl && e.composedPath().includes(hostEl)) return;
    const target = e.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
    ) {
      return;
    }

    setTimeout(() => {
      if (dragging || justFinishedDrag) return;
      const text = getDeepSelectionText();
      if (text.length < 10) {
        if (mode === 'bar') closeWidget();
        return;
      }

      // If an answer card or Idea form is open and selection hasn't changed, keep it open!
      if ((mode === 'card' || mode === 'idea') && activeAnchor?.selectedText === text) {
        return;
      }
      const sel = window.getSelection();
      let rect: DOMRect | null = null;
      if (sel && sel.rangeCount > 0) {
        const r = sel.getRangeAt(0).getBoundingClientRect();
        if (r.width > 0 || r.height > 0) rect = r;
      }
      if (!rect) rect = new DOMRect(e.clientX, e.clientY, 1, 1);

      // Reset prior thread state whenever a new highlight opens the action bar
      // so hitting Ask on paragraph B never carries over paragraph A's history.
      if (activeAnchor?.selectedText !== text) {
        turns = [];
        quizDrafts = [];
        activeSourceId = undefined;
        activeHistoryId = undefined;
        errorText = '';
        missingKeyError = false;
        savedState = 'idle';
        copiedState = false;
      }

      activeAnchor = getSelectionAnchorInfo();
      cardPos = clampCardPosition(rect.top - 96, rect.left);
      mode = 'bar';
      render();
    }, 20);
  });

  document.addEventListener('mousedown', (e) => {
    if (hostEl && e.composedPath().includes(hostEl)) return;
    // Only dismiss the highlight action BAR on outside click — keep an active answer card open!
    if (mode === 'bar') {
      closeWidget();
    }
  });
}
