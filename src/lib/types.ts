export interface SyncMeta {
  id: string;
  createdAt: number;
  updatedAt: number;
  deletedAt?: number;
}

export type SourceKind = 'pdf' | 'article' | 'newsletter';
export type ActionType = 'explain' | 'summarize' | 'qa' | 'full_article';
export type QuizType = 'tradeoff' | 'transfer' | 'mechanism' | 'critique';
export type RetrievalMode = 'auto' | 'passage_only' | 'doc_and_web';
export type WebSearchProvider = 'none' | 'exa' | 'tavily' | 'brave' | 'serper';
export type ThemeMode = 'system' | 'light' | 'dark';

export interface DocChunk {
  chunkIndex: number;
  sectionId: string; // e.g. "sec-3" or "p-42"
  label: string;     // e.g. "Ch. 2: Attention" or "p. 42"
  pageNumber?: number;
  text: string;
}

export interface PdfPageText {
  pageNumber: number;
  text: string;
}

export interface PdfTocEntry {
  title: string;
  pageNumber: number;
}

export interface Source extends SyncMeta {
  title: string;
  url: string;
  kind: SourceKind;
  totalPages?: number;
  fingerprint?: string;
}

export interface SavedItem extends SyncMeta {
  sourceId: string;
  sourceTitle: string;
  sourceUrl: string;
  chapterOrPage: string;
  selectedText: string;
  fullText?: string; // populated when using "Save Full Article"
  aiResponse: string;
  actionType: ActionType;
  myNote: string;
  tags: string[];
  questionIds: string[];
}

export interface QuizAttempt {
  userAnswer: string;
  feedback: string;
  coveredPoints: string[];
  missedPoints: string[];
  scoreLabel: 'missed' | 'partial' | 'solid';
  gradedAt: number;
}

export interface QuizQuestion extends SyncMeta {
  sourceId: string;
  savedItemId?: string;
  chapterOrPage: string;
  type: QuizType;
  question: string;
  hint: string;
  keyPoints: string[];
  sourceExcerpt: string;
  status: 'banked' | 'reviewed';
  lastAttempt?: QuizAttempt;
}

export interface MemoryKeyTerm {
  term: string;
  definition: string;
  anchor: string;
}

export interface MemoryConfusion {
  topic: string;
  note: string;
  anchor: string;
  createdAt: number;
}

export interface MemoryAnchor {
  chapterOrPage: string;
  takeaway: string;
}

export interface DocumentMemory extends SyncMeta {
  sourceId: string;
  userGoal: string;
  runningSummary: string;
  keyTerms: MemoryKeyTerm[];
  confusionLog: MemoryConfusion[];
  recentAnchors: MemoryAnchor[];
}

export type IdeaStatus = 'inbox' | 'revisit' | 'archived';

export interface IdeaNote extends SyncMeta {
  title: string;
  body: string;
  tags: string[];
  sourceId?: string;
  sourceTitle?: string;
  chapterOrPage?: string;
  linkedExcerpt?: string;
  status: IdeaStatus;
  revisitAt?: number;
}

export interface CachedPdfDoc {
  id: string;
  title: string;
  sourceUrl: string;
  totalPages: number;
  pages: PdfPageText[];
  chunks: DocChunk[];
  toc: PdfTocEntry[];
  isScannedLikely: boolean;
  openedAt: number;
}

export interface LLMProfile {
  id: string;
  name: string;
  baseUrl: string;
  apiKey: string;
  model: string;
}

export interface WebSearchSettings {
  provider: WebSearchProvider;
  apiKey: string;
}

export interface GoogleDriveSettings {
  clientId: string;
  accessToken?: string;
  tokenExpiresAt?: number;
  lastFileId?: string;
  lastSyncAt?: number;
  exportMarkdownMirror: boolean;
}

export interface ExtensionSettings {
  profiles: LLMProfile[];
  activeProfileId: string;
  autoQuiz: boolean;
  enableTools: boolean;
  popoverEnabled: boolean;
  retrievalMode: RetrievalMode;
  theme: ThemeMode;
  webSearch: WebSearchSettings;
  googleDrive: GoogleDriveSettings;
  unsyncedChanges: number;
}

export interface PendingStudyAction {
  id: string;
  sourceType: 'web' | 'pdf';
  sourceId?: string;
  title: string;
  url: string;
  chapterOrPage: string;
  selectedText: string;
  surroundingContext: string;
  anchorIndex: number;
  pageNumber?: number;
  action: 'explain' | 'summarize' | 'ask' | 'quick_idea';
  question?: string;
  createdAt: number;
}

export interface SyncBundle {
  schemaVersion: 1;
  exportedAt: number;
  sources: Source[];
  savedItems: SavedItem[];
  quizQuestions: QuizQuestion[];
  docMemories: DocumentMemory[];
  ideas: IdeaNote[];
}

export interface ToolTraceEvent {
  id: string;
  tool: 'get_previous_context' | 'search_doc' | 'read_section' | 'search_my_notes' | 'web_search';
  args: Record<string, unknown>;
  status: 'running' | 'done' | 'error';
  summary: string;
}

export interface QuizDraft {
  tempId: string;
  type: QuizType;
  question: string;
  hint: string;
  keyPoints: string[];
  sourceExcerpt: string;
  kept: boolean;
}

export interface DocumentContextSnapshot {
  sourceType: 'web' | 'pdf' | 'manual';
  sourceId?: string;
  title: string;
  url: string;
  chapterOrPage: string;
  selectedText: string;
  surroundingContext: string;
  anchorIndex: number;
  pageNumber?: number;
  totalLength: number;
  tabId?: number;
}

export interface WebSearchResult {
  title: string;
  url: string;
  snippet: string;
}

export interface SearchHit {
  chunkIndex: number;
  sectionId: string;
  label: string;
  pageNumber?: number;
  score: number;
  snippet: string;
}

export interface HistoryTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface RecentHistoryEntry {
  id: string;
  surface: 'inline' | 'panel';
  actionType: 'explain' | 'summarize' | 'qa';
  title: string;
  url: string;
  chapterOrPage: string;
  selectedText: string;
  turns: HistoryTurn[];
  quizDrafts?: QuizDraft[];
  savedItemId?: string;
  sourceId?: string;
  createdAt: number;
  updatedAt: number;
}
