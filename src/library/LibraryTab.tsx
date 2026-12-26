import { useMemo, useRef, useState } from 'react';
import {
  Download,
  Upload,
  Search,
  Trash2,
  ExternalLink,
  BookOpen,
  FileText,
  Edit3,
  Check,
  X,
} from 'lucide-react';
import {
  deleteSavedItem,
  exportSyncBundle,
  importAndMergeSyncBundle,
  upsertSavedItem,
} from '../lib/db';
import { downloadTextFile, exportStudyMarkdown } from '../lib/exportMarkdown';
import { incrementUnsynced } from '../lib/settings';
import type {
  DocumentMemory,
  IdeaNote,
  QuizQuestion,
  SavedItem,
  Source,
  SyncBundle,
} from '../lib/types';
import { MarkdownView } from '../components/MarkdownView';

interface LibraryTabProps {
  sources: Source[];
  items: SavedItem[];
  questions: QuizQuestion[];
  memories: DocumentMemory[];
  ideas: IdeaNote[];
  onRefresh: () => Promise<void>;
  onToast: (msg: string) => void;
}

export function LibraryTab({
  sources,
  items,
  questions,
  memories,
  ideas,
  onRefresh,
  onToast,
}: LibraryTabProps) {
  const [selectedSourceId, setSelectedSourceId] = useState<string>('all');
  const [selectedChapter, setSelectedChapter] = useState<string>('all');
  const [selectedTag, setSelectedTag] = useState<string>('all');
  const [search, setSearch] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftNote, setDraftNote] = useState('');
  const [expandedFullIds, setExpandedFullIds] = useState<Set<string>>(new Set());
  const importRef = useRef<HTMLInputElement>(null);

  const allTags = useMemo(() => {
    const s = new Set<string>();
    items.forEach((i) => i.tags.forEach((t) => s.add(t)));
    return Array.from(s).sort();
  }, [items]);

  const chaptersForSource = useMemo(() => {
    if (selectedSourceId === 'all') return [];
    const s = new Set<string>();
    items
      .filter((i) => i.sourceId === selectedSourceId)
      .forEach((i) => s.add(i.chapterOrPage || 'General'));
    return Array.from(s).sort();
  }, [items, selectedSourceId]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((item) => {
      if (selectedSourceId !== 'all' && item.sourceId !== selectedSourceId) return false;
      if (selectedChapter !== 'all' && (item.chapterOrPage || 'General') !== selectedChapter)
        return false;
      if (selectedTag !== 'all' && !item.tags.includes(selectedTag)) return false;
      if (q) {
        const hay = `${item.sourceTitle} ${item.chapterOrPage} ${item.selectedText} ${item.fullText ?? ''} ${item.aiResponse} ${item.myNote} ${item.tags.join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [items, search, selectedChapter, selectedSourceId, selectedTag]);

  const handleExportMd = () => {
    const targetSources =
      selectedSourceId === 'all'
        ? sources
        : sources.filter((s) => s.id === selectedSourceId);
    const targetQuestions =
      selectedSourceId === 'all'
        ? questions
        : questions.filter((q) => q.sourceId === selectedSourceId);
    const md = exportStudyMarkdown({
      title:
        selectedSourceId === 'all'
          ? 'Sidenote Library'
          : targetSources[0]?.title || 'Sidenote Export',
      sources: targetSources,
      items: filtered,
      questions: targetQuestions,
      memories: selectedSourceId === 'all' ? memories : memories.filter((m) => m.sourceId === selectedSourceId),
      ideas: selectedSourceId === 'all' ? ideas : ideas.filter((i) => i.sourceId === selectedSourceId),
    });
    const slug = (selectedSourceId === 'all' ? 'study-library' : targetSources[0]?.title || 'notes')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .slice(0, 48);
    downloadTextFile(`${slug}.md`, md);
    onToast('Exported Obsidian Markdown');
  };

  const handleExportJson = async () => {
    const bundle = await exportSyncBundle();
    downloadTextFile(
      `sidenote-backup-${new Date().toISOString().slice(0, 10)}.json`,
      JSON.stringify(bundle, null, 2),
      'application/json'
    );
    onToast('Exported JSON backup');
  };

  const handleImportJson = async (file?: File) => {
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text()) as SyncBundle;
      if (parsed.schemaVersion !== 1) throw new Error('Invalid backup format.');
      await importAndMergeSyncBundle(parsed);
      await onRefresh();
      onToast('Imported & merged backup cleanly');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to import JSON');
    }
  };

  const saveEdit = async (item: SavedItem) => {
    await upsertSavedItem({ ...item, myNote: draftNote.trim(), updatedAt: Date.now() });
    await incrementUnsynced(1);
    setEditingId(null);
    await onRefresh();
    onToast('Updated personal note');
  };

  const handleDelete = async (id: string) => {
    await deleteSavedItem(id);
    await incrementUnsynced(1);
    await onRefresh();
    onToast('Deleted note');
  };

  const toggleFull = (id: string) => {
    setExpandedFullIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
      {/* Left Sidebar: Sources -> Chapters + Tags */}
      <aside className="lg:col-span-3 space-y-4">
        <div className="rounded-xl bg-white border border-zinc-200 p-3 space-y-1">
          <h3 className="text-[11px] font-semibold uppercase tracking-wide text-zinc-500 px-2 pb-1">
            Sources ({sources.length})
          </h3>
          <button
            type="button"
            onClick={() => {
              setSelectedSourceId('all');
              setSelectedChapter('all');
            }}
            className={`w-full text-left flex items-center justify-between px-2 py-1.5 rounded-lg text-xs ${
              selectedSourceId === 'all'
                ? 'bg-accent-muted text-accent font-semibold'
                : 'text-zinc-700 hover:bg-zinc-100'
            }`}
          >
            <span>All Sources</span>
            <span className="text-[11px] font-medium text-stone-500">{items.length}</span>
          </button>

          {sources.map((src) => {
            const count = items.filter((i) => i.sourceId === src.id).length;
            if (count === 0 && !questions.some((q) => q.sourceId === src.id)) return null;
            return (
              <div key={src.id}>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedSourceId(src.id);
                    setSelectedChapter('all');
                  }}
                  className={`w-full text-left flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg text-xs ${
                    selectedSourceId === src.id
                      ? 'bg-accent-muted text-accent font-semibold'
                      : 'text-zinc-700 hover:bg-zinc-100'
                  }`}
                >
                  <span className="flex items-center gap-1.5 truncate">
                    {src.kind === 'pdf' ? (
                      <FileText className="w-3.5 h-3.5 shrink-0" />
                    ) : (
                      <BookOpen className="w-3.5 h-3.5 shrink-0" />
                    )}
                    <span className="truncate">{src.title}</span>
                  </span>
                  <span className="text-[11px] text-zinc-400 shrink-0">{count}</span>
                </button>

                {selectedSourceId === src.id && chaptersForSource.length > 1 && (
                  <div className="ml-5 mt-1 space-y-0.5 border-l border-zinc-200 pl-2">
                    <button
                      type="button"
                      onClick={() => setSelectedChapter('all')}
                      className={`block w-full text-left px-1.5 py-1 rounded text-[11px] ${
                        selectedChapter === 'all'
                          ? 'text-accent font-semibold'
                          : 'text-zinc-500 hover:text-zinc-800'
                      }`}
                    >
                      All chapters / pages
                    </button>
                    {chaptersForSource.map((ch) => (
                      <button
                        key={ch}
                        type="button"
                        onClick={() => setSelectedChapter(ch)}
                        className={`block w-full text-left px-1.5 py-1 rounded text-[11px] truncate ${
                          selectedChapter === ch
                            ? 'text-accent font-semibold bg-accent-muted/50'
                            : 'text-zinc-500 hover:text-zinc-800'
                        }`}
                      >
                        {ch}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {allTags.length > 0 && (
          <div className="rounded-xl bg-white border border-zinc-200 p-3 space-y-2">
            <h3 className="text-[11px] font-semibold uppercase tracking-wide text-zinc-500">
              Tags
            </h3>
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => setSelectedTag('all')}
                className={`px-2 py-0.5 rounded-full text-[11px] border ${
                  selectedTag === 'all'
                    ? 'bg-ink text-white border-ink'
                    : 'bg-zinc-50 text-zinc-600 border-zinc-200 hover:bg-zinc-100'
                }`}
              >
                All
              </button>
              {allTags.map((tag) => (
                <button
                  key={tag}
                  type="button"
                  onClick={() => setSelectedTag(tag)}
                  className={`px-2 py-0.5 rounded-full text-[11px] border ${
                    selectedTag === tag
                      ? 'bg-accent text-white border-accent'
                      : 'bg-zinc-50 text-zinc-600 border-zinc-200 hover:bg-zinc-100'
                  }`}
                >
                  #{tag}
                </button>
              ))}
            </div>
          </div>
        )}
      </aside>

      {/* Main Feed */}
      <section className="lg:col-span-9 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="relative flex-1 min-w-[220px]">
            <Search className="w-4 h-4 text-zinc-400 absolute left-3 top-2.5" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search highlights, notes, explanations, full articles…"
              className="w-full pl-9 pr-3 py-2 rounded-xl border border-stone-200 bg-white text-xs text-ink placeholder:text-stone-500 focus:border-accent focus:outline-none transition-colors"
            />
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={handleExportMd}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-accent hover:bg-accent-hover text-white text-xs font-medium"
            >
              <Download className="w-3.5 h-3.5" /> Export Markdown
            </button>
            <button
              type="button"
              onClick={() => void handleExportJson()}
              className="px-2.5 py-2 rounded-lg border border-zinc-200 bg-white hover:bg-zinc-50 text-xs font-medium text-zinc-700"
            >
              JSON Backup
            </button>
            <button
              type="button"
              onClick={() => importRef.current?.click()}
              className="inline-flex items-center gap-1 px-2.5 py-2 rounded-lg border border-zinc-200 bg-white hover:bg-zinc-50 text-xs font-medium text-zinc-700"
            >
              <Upload className="w-3.5 h-3.5" /> Import
            </button>
            <input
              ref={importRef}
              type="file"
              accept="application/json"
              className="hidden"
              onChange={(e) => void handleImportJson(e.target.files?.[0])}
            />
          </div>
        </div>

        {filtered.length === 0 ? (
          <div className="rounded-xl bg-white border border-stone-200 p-12 text-center space-y-2.5 shadow-sm">
            <p className="text-sm font-semibold text-ink">No saved notes yet</p>
            <p className="text-xs text-slate-600 max-w-sm mx-auto leading-relaxed">
              Open the Side Panel while reading a blog, newsletter, or PDF, then hit{' '}
              <strong>Save to Library</strong> or <strong>Save article</strong>.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {filtered.map((item) => {
              const linkedQ = questions.filter((q) => item.questionIds.includes(q.id));
              const isFull = item.actionType === 'full_article' && Boolean(item.fullText);
              const isExpanded = expandedFullIds.has(item.id);
              return (
                <article
                  key={item.id}
                  className="rounded-xl bg-white border border-zinc-200 p-4 space-y-3 shadow-sm"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-xs font-semibold text-ink">
                          {item.sourceTitle}
                        </span>
                        <span className="text-[11px] px-2 py-0.5 rounded bg-zinc-100 text-zinc-600">
                          {item.chapterOrPage || 'General'}
                        </span>
                        <span className="text-[10px] uppercase tracking-wide px-1.5 py-0.5 rounded bg-accent-muted text-accent font-semibold">
                          {item.actionType.replace('_', ' ')}
                        </span>
                      </div>
                      <p className="text-[11px] text-zinc-400 mt-0.5">
                        {new Date(item.createdAt).toLocaleString()}
                      </p>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      {item.sourceUrl && /^https?:\/\//.test(item.sourceUrl) && (
                        <a
                          href={item.sourceUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="p-1.5 rounded hover:bg-zinc-100 text-zinc-500"
                          title="Open source URL"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                        </a>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setEditingId(item.id);
                          setDraftNote(item.myNote);
                        }}
                        className="p-1.5 rounded hover:bg-zinc-100 text-zinc-500"
                        title="Edit personal note"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDelete(item.id)}
                        className="p-1.5 rounded hover:bg-rose-50 text-zinc-400 hover:text-rose-600"
                        title="Delete"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {isFull ? (
                    <div className="rounded-lg bg-paper border border-zinc-200 p-3">
                      <MarkdownView
                        content={
                          isExpanded
                            ? item.fullText!
                            : `${item.fullText!.slice(0, 800)}${item.fullText!.length > 800 ? '…' : ''}`
                        }
                      />
                      {item.fullText!.length > 800 && (
                        <button
                          type="button"
                          onClick={() => toggleFull(item.id)}
                          className="mt-2 text-xs font-medium text-accent hover:underline"
                        >
                          {isExpanded ? 'Collapse full article' : `Expand full article (${Math.round(item.fullText!.length / 1000)}k chars)`}
                        </button>
                      )}
                    </div>
                  ) : (
                    <>
                      {item.selectedText && (
                        <blockquote className="border-l-[3px] border-accent pl-3 py-0.5 text-sm font-serif text-zinc-700 bg-accent-muted/40 rounded-r-md">
                          {item.selectedText}
                        </blockquote>
                      )}
                      {item.aiResponse && (
                        <div className="rounded-lg bg-zinc-50/70 border border-zinc-100 p-3">
                          <MarkdownView content={item.aiResponse} />
                        </div>
                      )}
                    </>
                  )}

                  {editingId === item.id ? (
                    <div className="space-y-2">
                      <textarea
                        rows={3}
                        value={draftNote}
                        onChange={(e) => setDraftNote(e.target.value)}
                        className="w-full rounded-lg border border-accent px-2.5 py-1.5 text-xs focus:outline-none"
                        placeholder="Your personal thoughts in Markdown…"
                      />
                      <div className="flex justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => setEditingId(null)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-zinc-300 text-xs"
                        >
                          <X className="w-3 h-3" /> Cancel
                        </button>
                        <button
                          type="button"
                          onClick={() => void saveEdit(item)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-accent text-white text-xs font-medium"
                        >
                          <Check className="w-3 h-3" /> Save
                        </button>
                      </div>
                    </div>
                  ) : (
                    item.myNote && (
                      <div className="rounded-lg bg-warm-soft/50 border border-warm/20 px-3 py-2 text-xs text-zinc-800">
                        <strong className="text-warm">My thoughts:</strong> {item.myNote}
                      </div>
                    )
                  )}

                  <div className="flex items-center justify-between gap-2 flex-wrap pt-1">
                    <div className="flex flex-wrap gap-1">
                      {item.tags.map((tag) => (
                        <span
                          key={tag}
                          className="px-2 py-0.5 rounded-full bg-zinc-100 text-zinc-600 text-[11px]"
                        >
                          #{tag}
                        </span>
                      ))}
                    </div>
                    {linkedQ.length > 0 && (
                      <span className="text-[11px] font-medium text-accent">
                        {linkedQ.length} linked quiz question{linkedQ.length > 1 ? 's' : ''}
                      </span>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
