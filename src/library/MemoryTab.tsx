import { useState } from 'react';
import { Brain, Edit3 } from 'lucide-react';
import { upsertDocMemory } from '../lib/db';
import { incrementUnsynced } from '../lib/settings';
import type { DocumentMemory, Source } from '../lib/types';
import { MemoryDrawer } from '../components/MemoryDrawer';

interface MemoryTabProps {
  sources: Source[];
  memories: DocumentMemory[];
  onRefresh: () => Promise<void>;
  onToast: (msg: string) => void;
}

export function MemoryTab({ sources, memories, onRefresh, onToast }: MemoryTabProps) {
  const [editing, setEditing] = useState<DocumentMemory | null>(null);
  const sourceMap = new Map(sources.map((s) => [s.id, s]));

  return (
    <div className="space-y-4">
      <p className="text-xs text-slate-700 max-w-2xl leading-relaxed">
        Each book, newsletter, or article builds its own compact study memory when you save
        notes. The agent reads it to connect later passages back to earlier terms and weak
        spots—and you stay in full control.
      </p>

      {memories.length === 0 ? (
        <div className="rounded-xl bg-white border border-stone-200 p-12 text-center space-y-2.5 shadow-sm">
          <Brain className="w-8 h-8 mx-auto text-accent/80" />
          <p className="text-sm font-semibold text-ink">No document memories yet</p>
          <p className="text-xs text-slate-600 max-w-sm mx-auto leading-relaxed">
            Save your first note from the Side Panel (or open the Memory drawer there) to start
            building per-document context.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {memories.map((mem) => {
            const title = sourceMap.get(mem.sourceId)?.title || mem.sourceId;
            return (
              <div
                key={mem.id}
                className="rounded-xl bg-white border border-zinc-200 p-4 space-y-3 shadow-sm"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold text-ink">{title}</h3>
                    <p className="text-[11px] text-zinc-400">
                      Updated {new Date(mem.updatedAt).toLocaleString()}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setEditing(mem)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-zinc-200 hover:bg-zinc-50 text-xs text-zinc-700"
                  >
                    <Edit3 className="w-3 h-3" /> Edit
                  </button>
                </div>

                {mem.userGoal && (
                  <p className="text-xs text-accent font-medium bg-accent-muted rounded-lg px-2.5 py-1.5">
                    Goal: {mem.userGoal}
                  </p>
                )}

                {mem.runningSummary && (
                  <p className="text-xs text-zinc-700 leading-relaxed">{mem.runningSummary}</p>
                )}

                {mem.keyTerms.length > 0 && (
                  <div>
                    <p className="text-[11px] font-semibold text-zinc-500 uppercase tracking-wide mb-1">
                      Key Terms ({mem.keyTerms.length})
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {mem.keyTerms.map((t, i) => (
                        <span
                          key={`${t.term}-${i}`}
                          title={t.definition}
                          className="px-2 py-0.5 rounded bg-zinc-100 text-zinc-700 text-[11px]"
                        >
                          {t.term}
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                {mem.confusionLog.length > 0 && (
                  <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5">
                    {mem.confusionLog.length} tracked weak spot
                    {mem.confusionLog.length > 1 ? 's' : ''} feeding Deep Quiz prompts
                  </p>
                )}
              </div>
            );
          })}
        </div>
      )}

      <MemoryDrawer
        open={Boolean(editing)}
        sourceId={editing?.sourceId || ''}
        sourceTitle={editing ? sourceMap.get(editing.sourceId)?.title || editing.sourceId : ''}
        memory={editing}
        onClose={() => setEditing(null)}
        onSave={async (next) => {
          await upsertDocMemory(next);
          await incrementUnsynced(1);
          await onRefresh();
          onToast('Memory updated');
        }}
      />
    </div>
  );
}
