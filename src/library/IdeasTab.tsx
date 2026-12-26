import { useMemo, useState } from 'react';
import { Lightbulb, Plus, Trash2, Calendar, Archive, Check } from 'lucide-react';
import { deleteIdea, upsertIdea } from '../lib/db';
import { incrementUnsynced } from '../lib/settings';
import type { IdeaNote, IdeaStatus, Source } from '../lib/types';
import { IdeaCaptureModal } from '../components/IdeaCaptureModal';
import { MarkdownView } from '../components/MarkdownView';

interface IdeasTabProps {
  ideas: IdeaNote[];
  sources: Source[];
  onRefresh: () => Promise<void>;
  onToast: (msg: string) => void;
}

export function IdeasTab({ ideas, sources, onRefresh, onToast }: IdeasTabProps) {
  const [filter, setFilter] = useState<'due' | 'inbox' | 'revisit' | 'archived' | 'all'>('due');
  const [showNew, setShowNew] = useState(false);

  const now = Date.now();
  const dueCount = useMemo(
    () => ideas.filter((i) => i.status === 'revisit' && (i.revisitAt ?? 0) <= now).length,
    [ideas, now]
  );

  const filtered = useMemo(() => {
    return ideas.filter((idea) => {
      if (filter === 'all') return true;
      if (filter === 'due') return idea.status === 'revisit' && (idea.revisitAt ?? 0) <= now;
      return idea.status === filter;
    });
  }, [filter, ideas, now]);

  const snoozeIdea = async (idea: IdeaNote, days: number) => {
    await upsertIdea({
      ...idea,
      status: 'revisit',
      revisitAt: Date.now() + days * 86_400_000,
      updatedAt: Date.now(),
    });
    await incrementUnsynced(1);
    await onRefresh();
    onToast(`Snoozed for ${days} day${days === 1 ? '' : 's'}`);
  };

  const setStatus = async (idea: IdeaNote, status: IdeaStatus) => {
    await upsertIdea({
      ...idea,
      status,
      revisitAt: status === 'revisit' ? idea.revisitAt : undefined,
      updatedAt: Date.now(),
    });
    await incrementUnsynced(1);
    await onRefresh();
    onToast(`Moved to ${status}`);
  };

  const handleDelete = async (id: string) => {
    await deleteIdea(id);
    await incrementUnsynced(1);
    await onRefresh();
    onToast('Deleted idea');
  };

  const sourceMap = new Map(sources.map((s) => [s.id, s]));

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1.5 flex-wrap">
          {[
            { key: 'due', label: `Revisit Due (${dueCount})` },
            { key: 'revisit', label: 'Scheduled' },
            { key: 'inbox', label: 'Inbox' },
            { key: 'archived', label: 'Archived' },
            { key: 'all', label: `All (${ideas.length})` },
          ].map((f) => (
            <button
              key={f.key}
              type="button"
              onClick={() => setFilter(f.key as typeof filter)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
                filter === f.key
                  ? 'bg-warm-soft border-warm/40 text-warm'
                  : 'bg-white border-zinc-200 text-zinc-600 hover:bg-zinc-50'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={() => setShowNew(true)}
          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-accent hover:bg-accent-hover text-white text-xs font-medium"
        >
          <Plus className="w-3.5 h-3.5" /> New Idea
        </button>
      </div>

      {filtered.length === 0 ? (
        <div className="rounded-xl bg-white border border-stone-200 p-12 text-center space-y-2.5 shadow-sm">
          <Lightbulb className="w-8 h-8 mx-auto text-warm/80" />
          <p className="text-sm font-semibold text-ink">
            {filter === 'due' ? 'No ideas due for reflection right now' : 'No ideas here yet'}
          </p>
          <p className="text-xs text-slate-600 max-w-sm mx-auto leading-relaxed">
            Press <kbd className="px-1.5 py-0.5 rounded bg-stone-100 border border-stone-300 font-mono text-[11px] text-ink">Alt+Shift+I</kbd>{' '}
            anywhere in Brave to capture an idea linked to what you&apos;re reading.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {filtered.map((idea) => {
            const linked = idea.sourceId ? sourceMap.get(idea.sourceId) : undefined;
            const isDue = idea.status === 'revisit' && (idea.revisitAt ?? 0) <= now;
            return (
              <article
                key={idea.id}
                className={`rounded-xl bg-white border p-4 space-y-3 shadow-sm ${
                  isDue ? 'border-amber-300 ring-1 ring-amber-200/60' : 'border-zinc-200'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold text-ink">{idea.title}</h3>
                    <div className="flex items-center gap-2 mt-0.5 text-[11px] text-zinc-500">
                      <span className="uppercase tracking-wide font-medium">{idea.status}</span>
                      {idea.revisitAt && (
                        <span className={`inline-flex items-center gap-1 ${isDue ? 'text-warm font-semibold' : ''}`}>
                          <Calendar className="w-3 h-3" />
                          {new Date(idea.revisitAt).toISOString().slice(0, 10)}
                        </span>
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleDelete(idea.id)}
                    className="p-1 rounded hover:bg-rose-50 text-zinc-400 hover:text-rose-600"
                    title="Delete idea"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>

                {idea.linkedExcerpt && (
                  <blockquote className="border-l-2 border-accent pl-2.5 text-xs font-serif text-zinc-600">
                    {idea.linkedExcerpt}
                  </blockquote>
                )}

                <MarkdownView content={idea.body} />

                {(idea.sourceTitle || linked?.title) && (
                  <p className="text-[11px] text-zinc-500">
                    Sparked by <strong>{idea.sourceTitle || linked?.title}</strong>
                    {idea.chapterOrPage ? ` · ${idea.chapterOrPage}` : ''}
                  </p>
                )}

                {idea.tags.length > 0 && (
                  <div className="flex flex-wrap gap-1">
                    {idea.tags.map((t) => (
                      <span key={t} className="px-2 py-0.5 rounded-full bg-zinc-100 text-zinc-600 text-[11px]">
                        #{t}
                      </span>
                    ))}
                  </div>
                )}

                <div className="pt-2 border-t border-zinc-100 flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void snoozeIdea(idea, 1)}
                    className="px-2 py-1 rounded border border-zinc-200 bg-zinc-50 hover:bg-warm-soft text-[11px] text-zinc-700"
                  >
                    +1d
                  </button>
                  <button
                    type="button"
                    onClick={() => void snoozeIdea(idea, 7)}
                    className="px-2 py-1 rounded border border-zinc-200 bg-zinc-50 hover:bg-warm-soft text-[11px] text-zinc-700"
                  >
                    +1w
                  </button>
                  <button
                    type="button"
                    onClick={() => void snoozeIdea(idea, 30)}
                    className="px-2 py-1 rounded border border-zinc-200 bg-zinc-50 hover:bg-warm-soft text-[11px] text-zinc-700"
                  >
                    +1m
                  </button>
                  {idea.status !== 'inbox' && (
                    <button
                      type="button"
                      onClick={() => void setStatus(idea, 'inbox')}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded border border-zinc-200 text-[11px] text-zinc-700 hover:bg-zinc-50"
                    >
                      <Check className="w-3 h-3" /> Inbox
                    </button>
                  )}
                  {idea.status !== 'archived' && (
                    <button
                      type="button"
                      onClick={() => void setStatus(idea, 'archived')}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded border border-zinc-200 text-[11px] text-zinc-500 hover:bg-zinc-50 ml-auto"
                    >
                      <Archive className="w-3 h-3" /> Archive
                    </button>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}

      <IdeaCaptureModal
        open={showNew}
        onClose={() => setShowNew(false)}
        onSave={async (idea) => {
          await upsertIdea(idea);
          await incrementUnsynced(1);
          await onRefresh();
          onToast('Idea saved');
        }}
      />
    </div>
  );
}
