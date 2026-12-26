import { useEffect, useState } from 'react';
import { X, Brain, Plus, Trash2, Save } from 'lucide-react';
import type { DocumentMemory } from '../lib/types';

interface MemoryDrawerProps {
  open: boolean;
  sourceTitle: string;
  sourceId: string;
  memory: DocumentMemory | null;
  onClose: () => void;
  onSave: (next: DocumentMemory) => Promise<void>;
}

export function MemoryDrawer({
  open,
  sourceTitle,
  sourceId,
  memory,
  onClose,
  onSave,
}: MemoryDrawerProps) {
  const [userGoal, setUserGoal] = useState('');
  const [runningSummary, setRunningSummary] = useState('');
  const [keyTerms, setKeyTerms] = useState<DocumentMemory['keyTerms']>([]);
  const [confusionLog, setConfusionLog] = useState<DocumentMemory['confusionLog']>([]);
  const [newTerm, setNewTerm] = useState('');
  const [newDef, setNewDef] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setUserGoal(memory?.userGoal ?? '');
    setRunningSummary(memory?.runningSummary ?? '');
    setKeyTerms(memory?.keyTerms ?? []);
    setConfusionLog(memory?.confusionLog ?? []);
  }, [open, memory]);

  if (!open) return null;

  const handleAddTerm = () => {
    if (!newTerm.trim()) return;
    setKeyTerms((prev) => [
      ...prev,
      { term: newTerm.trim(), definition: newDef.trim() || '—', anchor: 'manual' },
    ]);
    setNewTerm('');
    setNewDef('');
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      const now = Date.now();
      await onSave({
        id: memory?.id || `mem-${sourceId}`,
        sourceId,
        userGoal: userGoal.trim(),
        runningSummary: runningSummary.trim(),
        keyTerms,
        confusionLog,
        recentAnchors: memory?.recentAnchors ?? [],
        createdAt: memory?.createdAt ?? now,
        updatedAt: now,
      });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/25 flex justify-end">
      <div className="w-full max-w-sm h-full bg-paper border-l border-zinc-200 flex flex-col shadow-xl">
        <div className="px-3.5 py-3 border-b border-zinc-200 flex items-center justify-between bg-white">
          <div className="flex items-center gap-2 min-w-0">
            <Brain className="w-4 h-4 text-accent shrink-0" />
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-ink truncate">Document Memory</h2>
              <p className="text-[11px] text-zinc-500 truncate">{sourceTitle}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded hover:bg-zinc-100 text-zinc-500"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-3.5 space-y-3.5 text-xs">
          <p className="text-[11px] text-zinc-500 bg-accent-muted border border-accent/20 rounded-lg p-2">
            This compact memory is injected into every prompt for this document. Edit it freely —
            the LLM never silently overwrites it mid-chat.
          </p>

          <div>
            <label className="block font-semibold text-zinc-700 mb-1">Reading Goal</label>
            <input
              value={userGoal}
              onChange={(e) => setUserGoal(e.target.value)}
              placeholder="e.g. Master attention math for systems work"
              className="w-full rounded-lg border border-zinc-300 bg-white px-2.5 py-1.5 text-xs focus:border-accent focus:outline-none"
            />
          </div>

          <div>
            <label className="block font-semibold text-zinc-700 mb-1">
              Rolling Summary (studied sections only)
            </label>
            <textarea
              rows={5}
              value={runningSummary}
              onChange={(e) => setRunningSummary(e.target.value)}
              placeholder="Updates automatically when you save notes, or write your own digest here…"
              className="w-full rounded-lg border border-zinc-300 bg-white px-2.5 py-1.5 text-xs focus:border-accent focus:outline-none"
            />
          </div>

          <div>
            <label className="block font-semibold text-zinc-700 mb-1">
              Key Terms ({keyTerms.length})
            </label>
            <div className="space-y-1.5 mb-2">
              {keyTerms.map((t, idx) => (
                <div
                  key={`${t.term}-${idx}`}
                  className="flex items-start justify-between gap-2 rounded-md border border-zinc-200 bg-white p-2"
                >
                  <div className="min-w-0">
                    <span className="font-semibold text-zinc-900">{t.term}</span>
                    <span className="text-zinc-500"> — {t.definition}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setKeyTerms((prev) => prev.filter((_, i) => i !== idx))}
                    className="text-zinc-400 hover:text-rose-600 shrink-0"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
            <div className="flex gap-1.5">
              <input
                value={newTerm}
                onChange={(e) => setNewTerm(e.target.value)}
                placeholder="Term"
                className="w-24 rounded border border-zinc-300 bg-white px-2 py-1 text-xs focus:border-accent focus:outline-none"
              />
              <input
                value={newDef}
                onChange={(e) => setNewDef(e.target.value)}
                placeholder="Short definition"
                className="flex-1 rounded border border-zinc-300 bg-white px-2 py-1 text-xs focus:border-accent focus:outline-none"
              />
              <button
                type="button"
                onClick={handleAddTerm}
                className="rounded border border-zinc-300 bg-white px-2 py-1 hover:bg-zinc-50"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {confusionLog.length > 0 && (
            <div>
              <label className="block font-semibold text-zinc-700 mb-1">
                Weak Spots / Open Confusions ({confusionLog.length})
              </label>
              <div className="space-y-1.5">
                {confusionLog.map((c, idx) => (
                  <div
                    key={`${c.topic}-${idx}`}
                    className="flex items-start justify-between gap-2 rounded-md border border-amber-200 bg-amber-50 p-2"
                  >
                    <div className="min-w-0">
                      <span className="font-semibold text-amber-900">{c.topic}</span>
                      <p className="text-amber-800/80 text-[11px]">{c.note}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        setConfusionLog((prev) => prev.filter((_, i) => i !== idx))
                      }
                      className="text-amber-500 hover:text-rose-600 shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="p-3 border-t border-zinc-200 bg-white flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 rounded-lg border border-zinc-300 text-xs font-medium text-zinc-700 hover:bg-zinc-50"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={handleSave}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-accent hover:bg-accent-hover text-white text-xs font-medium disabled:opacity-50"
          >
            <Save className="w-3.5 h-3.5" />
            {saving ? 'Saving…' : 'Save Memory'}
          </button>
        </div>
      </div>
    </div>
  );
}
