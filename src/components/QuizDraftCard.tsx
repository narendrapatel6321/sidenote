import { Check, X } from 'lucide-react';
import type { QuizDraft, QuizType } from '../lib/types';

const TYPE_LABEL: Record<QuizType, string> = {
  tradeoff: 'Trade-off',
  transfer: 'Transfer',
  mechanism: 'Mechanism',
  critique: 'Critique',
};

/**
 * Quiet, spoiler-free review question row shown while reading.
 * Question text, hint, and rubric remain hidden until Review / Quiz Mode.
 */
export function QuizDraftCard({
  draft,
  index,
  onToggleKeep,
}: {
  draft: QuizDraft;
  index: number;
  onToggleKeep: (tempId: string) => void;
}) {
  const label = TYPE_LABEL[draft.type] ?? 'Mechanism';

  return (
    <div
      className={`border-l-2 pl-2.5 py-1 flex items-center justify-between gap-2 text-xs transition-opacity ${
        draft.kept ? 'border-accent/60 opacity-100' : 'border-stone-300 opacity-50'
      }`}
    >
      <div className="min-w-0 truncate">
        <span className="font-medium text-ink">Question {index + 1}</span>
        <span className="text-slate-600"> · {label} · hidden until review</span>
      </div>

      <button
        type="button"
        onClick={() => onToggleKeep(draft.tempId)}
        title={draft.kept ? 'Drop this question from review' : 'Keep this question for review'}
        className="inline-flex items-center gap-1 shrink-0 rounded px-1.5 py-0.5 text-[11px] font-medium text-slate-600 hover:bg-stone-100 hover:text-ink transition-colors"
      >
        {draft.kept ? (
          <>
            <Check className="w-3 h-3 text-accent" /> Kept
          </>
        ) : (
          <>
            <X className="w-3 h-3" /> Dropped
          </>
        )}
      </button>
    </div>
  );
}
