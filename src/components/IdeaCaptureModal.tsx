import { useEffect, useState } from 'react';
import { Lightbulb, X, Calendar, Link2 } from 'lucide-react';
import type { IdeaNote, IdeaStatus } from '../lib/types';
import { makeId } from '../lib/settings';

interface IdeaCaptureModalProps {
  open: boolean;
  defaultSourceId?: string;
  defaultSourceTitle?: string;
  defaultChapterOrPage?: string;
  defaultExcerpt?: string;
  onClose: () => void;
  onSave: (idea: IdeaNote) => Promise<void>;
}

function addDays(days: number): string {
  const d = new Date(Date.now() + days * 86_400_000);
  return d.toISOString().slice(0, 10);
}

export function IdeaCaptureModal({
  open,
  defaultSourceId,
  defaultSourceTitle,
  defaultChapterOrPage,
  defaultExcerpt,
  onClose,
  onSave,
}: IdeaCaptureModalProps) {
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [tagsRaw, setTagsRaw] = useState('');
  const [attachSource, setAttachSource] = useState(true);
  const [status, setStatus] = useState<IdeaStatus>('revisit');
  const [revisitDate, setRevisitDate] = useState(addDays(7));
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setTitle('');
    setBody('');
    setTagsRaw('');
    setAttachSource(Boolean(defaultSourceTitle));
    setStatus('revisit');
    setRevisitDate(addDays(7));
  }, [open, defaultSourceTitle, defaultExcerpt]);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!body.trim() && !title.trim()) return;
    setSaving(true);
    try {
      const now = Date.now();
      const derivedTitle =
        title.trim() || body.trim().split('\n')[0].slice(0, 65) || 'Untitled Idea';
      const tags = tagsRaw
        .split(',')
        .map((t) => t.trim().replace(/^#/, ''))
        .filter(Boolean);

      const revisitAt =
        status === 'revisit' && revisitDate
          ? new Date(`${revisitDate}T09:00:00`).getTime()
          : undefined;

      await onSave({
        id: makeId('idea'),
        title: derivedTitle,
        body: body.trim() || derivedTitle,
        tags,
        sourceId: attachSource ? defaultSourceId : undefined,
        sourceTitle: attachSource ? defaultSourceTitle : undefined,
        chapterOrPage: attachSource ? defaultChapterOrPage : undefined,
        linkedExcerpt: attachSource && defaultExcerpt ? defaultExcerpt.slice(0, 420) : undefined,
        status,
        revisitAt,
        createdAt: now,
        updatedAt: now,
      });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/30 flex items-center justify-center p-3">
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-sm rounded-xl bg-white border border-zinc-200 shadow-2xl overflow-hidden"
      >
        <div className="px-3.5 py-2.5 border-b border-zinc-200 flex items-center justify-between bg-warm-soft/60">
          <div className="flex items-center gap-1.5 text-warm font-semibold text-sm">
            <Lightbulb className="w-4 h-4" />
            Quick Idea
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded hover:bg-white/70 text-zinc-500"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-3.5 space-y-2.5 text-xs">
          <input
            autoFocus
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Idea headline (optional)"
            className="w-full rounded-lg border border-zinc-300 px-2.5 py-1.5 text-xs font-medium focus:border-accent focus:outline-none"
          />

          <textarea
            rows={4}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            placeholder="Write the thought, connection, or project spark in Markdown…"
            className="w-full rounded-lg border border-zinc-300 px-2.5 py-1.5 text-xs focus:border-accent focus:outline-none"
          />

          <input
            value={tagsRaw}
            onChange={(e) => setTagsRaw(e.target.value)}
            placeholder="Tags (comma-separated, e.g. thesis, project)"
            className="w-full rounded-lg border border-zinc-300 px-2.5 py-1.5 text-xs focus:border-accent focus:outline-none"
          />

          {defaultSourceTitle && (
            <label className="flex items-start gap-2 rounded-lg border border-zinc-200 bg-zinc-50 p-2 cursor-pointer">
              <input
                type="checkbox"
                checked={attachSource}
                onChange={(e) => setAttachSource(e.target.checked)}
                className="mt-0.5 accent-teal-700"
              />
              <div className="min-w-0">
                <div className="flex items-center gap-1 font-medium text-zinc-800 truncate">
                  <Link2 className="w-3 h-3 shrink-0 text-accent" />
                  <span className="truncate">{defaultSourceTitle}</span>
                </div>
                {defaultChapterOrPage && (
                  <p className="text-[11px] text-zinc-500">{defaultChapterOrPage}</p>
                )}
              </div>
            </label>
          )}

          <div className="space-y-1.5 pt-0.5">
            <div className="flex items-center gap-1.5 font-medium text-zinc-700">
              <Calendar className="w-3.5 h-3.5 text-warm" />
              Reflect later
            </div>
            <div className="flex flex-wrap gap-1">
              {[
                { label: 'Inbox only', fn: () => setStatus('inbox') },
                { label: 'Tomorrow', fn: () => { setStatus('revisit'); setRevisitDate(addDays(1)); } },
                { label: 'Next week', fn: () => { setStatus('revisit'); setRevisitDate(addDays(7)); } },
                { label: 'Next month', fn: () => { setStatus('revisit'); setRevisitDate(addDays(30)); } },
              ].map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  onClick={preset.fn}
                  className="px-2 py-1 rounded-md border border-zinc-200 bg-zinc-50 hover:bg-warm-soft hover:border-warm/40 text-[11px] text-zinc-700"
                >
                  {preset.label}
                </button>
              ))}
            </div>
            {status === 'revisit' && (
              <input
                type="date"
                value={revisitDate}
                onChange={(e) => setRevisitDate(e.target.value)}
                className="rounded-md border border-zinc-300 px-2 py-1 text-[11px] focus:border-accent focus:outline-none"
              />
            )}
          </div>
        </div>

        <div className="px-3.5 py-2.5 border-t border-zinc-200 bg-zinc-50 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 rounded-lg border border-zinc-300 bg-white text-xs text-zinc-700 hover:bg-zinc-100"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving || (!body.trim() && !title.trim())}
            className="px-3 py-1.5 rounded-lg bg-accent hover:bg-accent-hover text-white text-xs font-medium disabled:opacity-50"
          >
            {saving ? 'Saving…' : 'Save Idea'}
          </button>
        </div>
      </form>
    </div>
  );
}
