import { useCallback, useEffect, useState } from 'react';
import {
  BookOpen,
  Brain,
  GraduationCap,
  HelpCircle,
  Lightbulb,
  Library,
  Settings,
  FileText,
  Sun,
  Moon,
  Monitor,
} from 'lucide-react';
import {
  applyThemeToDocument,
  nextThemeMode,
  themeLabel,
  watchSystemTheme,
} from '../lib/theme';
import { patchSettings } from '../lib/settings';
import {
  countDueIdeas,
  listDocMemories,
  listIdeas,
  listQuizQuestions,
  listSavedItems,
  listSources,
} from '../lib/db';
import { createDefaultSettings, loadSettings, onSettingsChanged } from '../lib/settings';
import type {
  DocumentMemory,
  ExtensionSettings,
  IdeaNote,
  QuizQuestion,
  SavedItem,
  Source,
} from '../lib/types';
import { SyncStatusButton } from '../components/SyncStatusButton';
import { LibraryTab } from './LibraryTab';
import { IdeasTab } from './IdeasTab';
import { QuizTab } from './QuizTab';
import { MemoryTab } from './MemoryTab';
import { GuideTab } from './GuideTab';
import { SettingsTab } from './SettingsTab';

type TabKey = 'library' | 'ideas' | 'quiz' | 'memory' | 'guide' | 'settings';

export function LibraryApp() {
  const initialTab = (() => {
    const hash = location.hash.replace('#', '') as TabKey;
    return ['library', 'ideas', 'quiz', 'memory', 'guide', 'settings'].includes(hash)
      ? hash
      : 'library';
  })();

  const [tab, setTab] = useState<TabKey>(initialTab);
  const [settings, setSettings] = useState<ExtensionSettings>(createDefaultSettings);
  const [sources, setSources] = useState<Source[]>([]);
  const [items, setItems] = useState<SavedItem[]>([]);
  const [questions, setQuestions] = useState<QuizQuestion[]>([]);
  const [memories, setMemories] = useState<DocumentMemory[]>([]);
  const [ideas, setIdeas] = useState<IdeaNote[]>([]);
  const [toast, setToast] = useState<string | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((prev) => (prev === msg ? null : prev)), 2500);
  }, []);

  const refreshAll = useCallback(async () => {
    const [s, it, q, m, id] = await Promise.all([
      listSources(),
      listSavedItems(),
      listQuizQuestions(),
      listDocMemories(),
      listIdeas(),
    ]);
    setSources(s);
    setItems(it);
    setQuestions(q);
    setMemories(m);
    setIdeas(id);
  }, []);

  useEffect(() => {
    void loadSettings().then(setSettings);
    void refreshAll();
    const onHash = () => {
      const next = location.hash.replace('#', '') as TabKey;
      if (['library', 'ideas', 'quiz', 'memory', 'guide', 'settings'].includes(next)) {
        setTab(next);
      }
    };
    window.addEventListener('hashchange', onHash);
    const unsub = onSettingsChanged(setSettings);
    return () => {
      window.removeEventListener('hashchange', onHash);
      unsub();
    };
  }, [refreshAll]);

  useEffect(() => {
    applyThemeToDocument(settings.theme);
    if (settings.theme !== 'system') return;
    return watchSystemTheme(() => applyThemeToDocument('system'));
  }, [settings.theme]);

  const dueCount = countDueIdeas(ideas);
  const bankedCount = questions.filter((q) => q.status === 'banked').length;

  const tabs: { key: TabKey; label: string; icon: React.ReactNode; badge?: number }[] = [
    { key: 'library', label: 'Library', icon: <Library className="w-4 h-4 shrink-0" /> },
    {
      key: 'ideas',
      label: 'Ideas',
      icon: <Lightbulb className="w-4 h-4 shrink-0" />,
      badge: dueCount > 0 ? dueCount : undefined,
    },
    {
      key: 'quiz',
      label: 'Quiz',
      icon: <GraduationCap className="w-4 h-4 shrink-0" />,
      badge: bankedCount > 0 ? bankedCount : undefined,
    },
    { key: 'memory', label: 'Memory', icon: <Brain className="w-3.5 h-3.5 shrink-0" /> },
    { key: 'guide', label: 'Guide', icon: <HelpCircle className="w-3.5 h-3.5 shrink-0" /> },
    { key: 'settings', label: 'Settings', icon: <Settings className="w-3.5 h-3.5 shrink-0" /> },
  ];

  return (
    <div className="min-h-screen flex flex-col bg-paper text-ink">
      <header className="sticky top-0 z-30 bg-white/95 backdrop-blur border-b border-stone-200 px-4 sm:px-5 py-2.5">
        <div className="max-w-6xl mx-auto flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <div className="flex items-center gap-3 md:gap-4 min-w-0 flex-wrap">
            <div className="flex items-center gap-2 shrink-0 pr-1">
              <BookOpen className="w-4 h-4 text-accent shrink-0" strokeWidth={1.75} />
              <span className="font-serif font-semibold text-[15px] tracking-tight text-ink whitespace-nowrap">
                Sidenote
              </span>
            </div>

            <nav
              aria-label="Primary navigation"
              className="flex items-center gap-0.5 sm:gap-1 flex-wrap"
            >
              {tabs.map((t) => (
                <button
                  key={t.key}
                  type="button"
                  onClick={() => {
                    setTab(t.key);
                    location.hash = t.key;
                  }}
                  className={`inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors duration-150 ${
                    tab === t.key
                      ? 'bg-accent-muted text-accent ring-1 ring-accent/20'
                      : 'text-slate-600 hover:bg-stone-100 hover:text-ink'
                  }`}
                >
                  {t.icon}
                  <span>{t.label}</span>
                  {t.badge !== undefined && (
                    <span
                      className={`ml-0.5 px-1.5 py-px rounded-full text-[10px] font-semibold leading-tight ${
                        t.key === 'ideas'
                          ? 'bg-amber-100 text-amber-900'
                          : 'bg-teal-100 text-teal-900'
                      }`}
                    >
                      {t.badge}
                    </span>
                  )}
                </button>
              ))}
            </nav>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              data-testid="theme-toggle-btn"
              onClick={() => {
                const next = nextThemeMode(settings.theme);
                setSettings((prev) => ({ ...prev, theme: next }));
                void patchSettings({ theme: next });
              }}
              aria-label={`Theme: ${themeLabel(settings.theme)} (click to cycle)`}
              title={`Theme: ${themeLabel(settings.theme)}`}
              className="inline-flex items-center gap-1 whitespace-nowrap shrink-0 px-2 py-1.5 rounded-lg border border-stone-200 bg-white hover:bg-stone-50 text-xs font-medium text-slate-700 transition-colors duration-150"
            >
              {settings.theme === 'dark' ? (
                <Moon className="w-3.5 h-3.5 shrink-0" />
              ) : settings.theme === 'light' ? (
                <Sun className="w-3.5 h-3.5 shrink-0" />
              ) : (
                <Monitor className="w-3.5 h-3.5 shrink-0" />
              )}
              <span className="hidden sm:inline">{themeLabel(settings.theme)}</span>
            </button>
            <button
              type="button"
              onClick={() => chrome.runtime.sendMessage({ type: 'OPEN_VIEWER' })}
              className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 px-2.5 py-1.5 rounded-lg border border-stone-200 bg-white hover:bg-stone-50 hover:border-stone-300 text-xs font-medium text-slate-700 transition-colors duration-150"
            >
              <FileText className="w-3.5 h-3.5 shrink-0" />
              <span>PDF Reader</span>
            </button>
            <SyncStatusButton
              settings={settings}
              onOpenSettings={() => setTab('settings')}
              onSynced={(msg) => {
                showToast(msg);
                void refreshAll();
              }}
            />
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-6xl w-full mx-auto px-5 py-6">
        {tab === 'library' && (
          <LibraryTab
            sources={sources}
            items={items}
            questions={questions}
            memories={memories}
            ideas={ideas}
            onRefresh={refreshAll}
            onToast={showToast}
          />
        )}
        {tab === 'ideas' && (
          <IdeasTab
            ideas={ideas}
            sources={sources}
            onRefresh={refreshAll}
            onToast={showToast}
          />
        )}
        {tab === 'quiz' && (
          <QuizTab
            sources={sources}
            questions={questions}
            settings={settings}
            onRefresh={refreshAll}
            onToast={showToast}
          />
        )}
        {tab === 'memory' && (
          <MemoryTab
            sources={sources}
            memories={memories}
            onRefresh={refreshAll}
            onToast={showToast}
          />
        )}
        {tab === 'guide' && (
          <GuideTab
            onGoSettings={() => {
              setTab('settings');
              location.hash = 'settings';
            }}
            onGoLibrary={() => {
              setTab('library');
              location.hash = 'library';
            }}
            onOpenPdf={() => chrome.runtime.sendMessage({ type: 'OPEN_VIEWER' })}
          />
        )}
        {tab === 'settings' && (
          <SettingsTab
            settings={settings}
            onUpdateSettings={setSettings}
            onRefreshData={refreshAll}
            onToast={showToast}
          />
        )}
      </main>

      {toast && (
        <div className="fixed bottom-5 right-5 z-50 bg-ink text-white text-xs px-4 py-2.5 rounded-lg shadow-lg">
          {toast}
        </div>
      )}
    </div>
  );
}
