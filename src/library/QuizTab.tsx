import { useMemo, useState } from 'react';
import { GraduationCap, Lightbulb, Loader2, Trash2, ChevronRight } from 'lucide-react';
import { deleteQuizQuestion, upsertQuizQuestion } from '../lib/db';
import { chatCompletion } from '../lib/llm';
import { buildRubricGraderPrompt, parseRubricGrade } from '../lib/prompts';
import { getActiveProfile, incrementUnsynced } from '../lib/settings';
import type { ExtensionSettings, QuizAttempt, QuizQuestion, Source } from '../lib/types';

interface QuizTabProps {
  sources: Source[];
  questions: QuizQuestion[];
  settings: ExtensionSettings;
  onRefresh: () => Promise<void>;
  onToast: (msg: string) => void;
}

const SCORE_STYLE: Record<QuizAttempt['scoreLabel'], string> = {
  solid: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  partial: 'bg-amber-50 text-amber-800 border-amber-200',
  missed: 'bg-rose-50 text-rose-800 border-rose-200',
};

export function QuizTab({
  sources,
  questions,
  settings,
  onRefresh,
  onToast,
}: QuizTabProps) {
  const [sourceFilter, setSourceFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'banked' | 'reviewed'>('all');
  const [activeIdx, setActiveIdx] = useState(0);
  const [answer, setAnswer] = useState('');
  const [showHint, setShowHint] = useState(false);
  const [grading, setGrading] = useState(false);
  const [attempt, setAttempt] = useState<QuizAttempt | null>(null);

  const filtered = useMemo(
    () =>
      questions.filter((q) => {
        if (sourceFilter !== 'all' && q.sourceId !== sourceFilter) return false;
        if (statusFilter !== 'all' && q.status !== statusFilter) return false;
        return true;
      }),
    [questions, sourceFilter, statusFilter]
  );

  const activeQ = filtered[activeIdx] || null;
  const sourceMap = new Map(sources.map((s) => [s.id, s]));

  const handleGrade = async () => {
    if (!activeQ || !answer.trim()) return;
    const profile = getActiveProfile(settings);
    if (!profile.apiKey.trim() && !profile.baseUrl.includes('localhost')) {
      onToast(`Configure an API key for "${profile.name}" in Settings first.`);
      return;
    }

    setGrading(true);
    try {
      const { system, user } = buildRubricGraderPrompt({
        question: activeQ.question,
        keyPoints: activeQ.keyPoints,
        sourceExcerpt: activeQ.sourceExcerpt,
        userAnswer: answer.trim(),
      });
      const res = await chatCompletion({
        profile,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
        temperature: 0.2,
      });
      const graded = parseRubricGrade(res.message.content ?? '', answer.trim());
      setAttempt(graded);
      await upsertQuizQuestion({
        ...activeQ,
        status: 'reviewed',
        lastAttempt: graded,
        updatedAt: Date.now(),
      });
      await incrementUnsynced(1);
      await onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Grading failed');
    } finally {
      setGrading(false);
    }
  };

  const nextQuestion = () => {
    setAnswer('');
    setShowHint(false);
    setAttempt(null);
    setActiveIdx((i) => (i + 1) % Math.max(1, filtered.length));
  };

  return (
    <div className="space-y-5 max-w-3xl mx-auto">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <select
            value={sourceFilter}
            onChange={(e) => {
              setSourceFilter(e.target.value);
              setActiveIdx(0);
              setAttempt(null);
            }}
            className="rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-xs focus:border-accent focus:outline-none"
          >
            <option value="all">All Sources ({questions.length})</option>
            {sources.map((s) => (
              <option key={s.id} value={s.id}>
                {s.title}
              </option>
            ))}
          </select>

          <select
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value as typeof statusFilter);
              setActiveIdx(0);
              setAttempt(null);
            }}
            className="rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-xs focus:border-accent focus:outline-none"
          >
            <option value="all">All Status</option>
            <option value="banked">Unreviewed</option>
            <option value="reviewed">Reviewed</option>
          </select>
        </div>

        {filtered.length > 0 && (
          <span className="text-xs text-zinc-500 font-medium">
            Question {activeIdx + 1} of {filtered.length}
          </span>
        )}
      </div>

      {!activeQ ? (
        <div className="rounded-xl bg-white border border-stone-200 p-12 text-center space-y-2.5 shadow-sm">
          <GraduationCap className="w-8 h-8 mx-auto text-accent/80" />
          <p className="text-sm font-semibold text-ink">No banked quiz questions yet</p>
          <p className="text-xs text-slate-600 max-w-sm mx-auto leading-relaxed">
            Hit <strong>Explain</strong> or <strong>Summarize</strong> in the Side Panel — deep
            rubric questions are generated automatically and saved with your notes.
          </p>
        </div>
      ) : (
        <div className="rounded-2xl bg-white border border-zinc-200 shadow-sm p-6 space-y-4">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="px-2 py-0.5 rounded bg-accent-muted text-accent border border-accent/20 text-[10.5px] font-semibold uppercase tracking-wide">
                {activeQ.type}
              </span>
              <span className="text-xs text-zinc-500">
                {sourceMap.get(activeQ.sourceId)?.title || 'Source'} · {activeQ.chapterOrPage}
              </span>
            </div>
            <button
              type="button"
              onClick={async () => {
                await deleteQuizQuestion(activeQ.id);
                await incrementUnsynced(1);
                await onRefresh();
                setActiveIdx(0);
                setAttempt(null);
                onToast('Removed question');
              }}
              className="p-1.5 rounded hover:bg-rose-50 text-zinc-400 hover:text-rose-600"
              title="Delete question"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>

          <h2 className="text-base font-semibold text-ink leading-snug">
            {activeQ.question}
          </h2>

          {activeQ.hint && (
            <div>
              <button
                type="button"
                onClick={() => setShowHint((v) => !v)}
                className="inline-flex items-center gap-1 text-xs text-warm hover:underline"
              >
                <Lightbulb className="w-3.5 h-3.5" />
                {showHint ? 'Hide hint' : 'Reveal hint'}
              </button>
              {showHint && (
                <p className="mt-1.5 text-xs bg-warm-soft/60 border border-warm/20 rounded-lg px-3 py-2 text-zinc-800">
                  {activeQ.hint}
                </p>
              )}
            </div>
          )}

          <div className="space-y-2">
            <textarea
              rows={5}
              value={answer}
              onChange={(e) => setAnswer(e.target.value)}
              placeholder="Write your answer first — the grader will check it strictly against the rubric key points…"
              className="w-full rounded-xl border border-stone-300 px-3 py-2.5 text-sm text-ink placeholder:text-stone-500 focus:border-accent focus:outline-none transition-colors"
            />
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                disabled={grading || !answer.trim()}
                onClick={() => void handleGrade()}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-accent hover:bg-accent-hover text-white text-xs font-semibold disabled:opacity-50"
              >
                {grading && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                {grading ? 'Grading against rubric…' : 'Check Answer'}
              </button>
              <button
                type="button"
                onClick={nextQuestion}
                className="inline-flex items-center gap-1 px-3 py-2 rounded-lg border border-zinc-200 hover:bg-zinc-50 text-xs font-medium text-zinc-700"
              >
                Next <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {(attempt || activeQ.lastAttempt) && (() => {
            const shown = attempt || activeQ.lastAttempt!;
            return (
              <div className="rounded-xl border border-zinc-200 bg-zinc-50 p-4 space-y-3">
                <div className="flex items-center gap-2">
                  <span
                    className={`px-2 py-0.5 rounded border text-xs font-semibold uppercase ${SCORE_STYLE[shown.scoreLabel]}`}
                  >
                    {shown.scoreLabel}
                  </span>
                  <span className="text-[11px] text-zinc-500">
                    Graded {new Date(shown.gradedAt).toLocaleString()}
                  </span>
                </div>
                <p className="text-xs text-zinc-800 leading-relaxed">{shown.feedback}</p>
                {shown.coveredPoints.length > 0 && (
                  <div>
                    <p className="text-[11px] font-semibold text-emerald-800">Covered:</p>
                    <ul className="list-disc ml-5 text-xs text-zinc-700">
                      {shown.coveredPoints.map((p, i) => <li key={i}>{p}</li>)}
                    </ul>
                  </div>
                )}
                {shown.missedPoints.length > 0 && (
                  <div>
                    <p className="text-[11px] font-semibold text-rose-800">Missed / sharpen:</p>
                    <ul className="list-disc ml-5 text-xs text-zinc-700">
                      {shown.missedPoints.map((p, i) => <li key={i}>{p}</li>)}
                    </ul>
                  </div>
                )}
                <div className="pt-2 border-t border-zinc-200">
                  <p className="text-[11px] font-semibold text-zinc-600 mb-1">Full rubric:</p>
                  <ul className="list-disc ml-5 text-xs text-zinc-600 space-y-0.5">
                    {activeQ.keyPoints.map((kp, i) => <li key={i}>{kp}</li>)}
                  </ul>
                </div>
              </div>
            );
          })()}
        </div>
      )}
    </div>
  );
}
