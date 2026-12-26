import { BookOpen, FileText, Highlighter, HelpCircle, Lightbulb, ArrowRight, ExternalLink } from 'lucide-react';

interface GuideTabProps {
  onGoSettings: () => void;
  onGoLibrary: () => void;
  onOpenPdf: () => void;
}

export function GuideTab({ onGoSettings, onGoLibrary, onOpenPdf }: GuideTabProps) {
  return (
    <div className="max-w-3xl mx-auto space-y-8 py-2">
      <header className="space-y-2 border-b border-stone-200 pb-6">
        <p className="text-xs font-medium uppercase tracking-wider text-slate-500">
          Getting started
        </p>
        <h1 className="font-serif text-2xl sm:text-3xl font-semibold text-ink tracking-tight">
          Welcome to Sidenote
        </h1>
        <p className="text-sm text-slate-600 leading-relaxed max-w-2xl">
          A quiet, local-first reading notebook for blogs, newsletters, and PDFs. You can save
          highlights, full articles, and personal ideas right away — no account or API key
          required to start.
        </p>
      </header>

      <section className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {[
          {
            step: '01',
            icon: <Highlighter className="w-4 h-4" />,
            title: 'Highlight any passage',
            body: 'Select a sentence on any blog or newsletter. A small bar appears right next to your selection with Explain, Summarize, Idea, and Ask — and your note stays right on the page.',
          },
          {
            step: '02',
            icon: <FileText className="w-4 h-4" />,
            title: 'Read PDFs locally',
            body: 'Open any book or paper PDF inside Sidenote’s built-in reader. Nothing is uploaded — pages stay private on your device, with instant highlight notes and chapter navigation.',
          },
          {
            step: '03',
            icon: <Lightbulb className="w-4 h-4" />,
            title: 'Review when you finish',
            body: 'Jot ideas with Alt+Shift+I anytime. When you explain a passage, Sidenote quietly saves 1–2 review questions hidden from view so you can test yourself later in Quiz.',
          },
        ].map((item) => (
          <div
            key={item.step}
            className="rounded-xl border border-stone-200 bg-white p-4 space-y-2.5"
          >
            <div className="flex items-center justify-between text-slate-500">
              <span className="font-mono text-[11px]">{item.step}</span>
              <span className="text-accent">{item.icon}</span>
            </div>
            <h2 className="font-serif text-sm font-semibold text-ink">{item.title}</h2>
            <p className="text-xs text-slate-600 leading-relaxed">{item.body}</p>
          </div>
        ))}
      </section>

      <section className="rounded-xl border border-stone-200 bg-white p-5 space-y-4">
        <div className="flex items-start justify-between gap-4 flex-wrap">
          <div className="space-y-1 max-w-xl">
            <h2 className="font-serif text-base font-semibold text-ink">
              Optional: Turn on explanations (takes ~1 minute)
            </h2>
            <p className="text-xs text-slate-600 leading-relaxed">
              Sidenote connects directly to your own free or paid AI key so we never charge you
              or see your reading history. Saving highlights, full articles, and ideas works even
              without a key.
            </p>
          </div>
          <button
            type="button"
            onClick={onGoSettings}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-accent hover:bg-accent-hover text-white text-xs font-semibold transition-colors whitespace-nowrap"
          >
            Open Settings <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>

        <ol className="list-decimal ml-5 space-y-1.5 text-xs text-slate-700 leading-relaxed">
          <li>
            Get a free API key from{' '}
            <a
              href="https://aistudio.google.com/apikey"
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-0.5 font-medium text-accent hover:underline"
            >
              Google AI Studio <ExternalLink className="w-3 h-3" />
            </a>{' '}
            (or use Groq, OpenRouter, OpenAI, or local Ollama).
          </li>
          <li>Paste it into <strong>Settings</strong> and click <strong>Test connection</strong>.</li>
          <li>Pin Sidenote via the puzzle-piece icon in Brave’s top toolbar for quick access.</li>
        </ol>
      </section>

      <section className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
        <div className="rounded-xl border border-stone-200 bg-white p-4 space-y-2">
          <h3 className="font-semibold text-ink flex items-center gap-1.5">
            <BookOpen className="w-3.5 h-3.5 text-accent" /> Everyday tips
          </h3>
          <ul className="space-y-1.5 text-slate-600 leading-relaxed">
            <li>• Floating note cards minimize quietly to a corner pill when idle — click the pill to bring them back.</li>
            <li>• Press <kbd className="px-1.5 py-0.5 rounded bg-stone-100 border border-stone-300 font-mono text-[10.5px] text-ink">Alt+Shift+I</kbd> to capture an idea linked to the current page.</li>
            <li>• Everything stays in one tab — clicking Library, Guide, or PDF Reader reuses the open tab.</li>
          </ul>
        </div>

        <div className="rounded-xl border border-stone-200 bg-white p-4 space-y-2">
          <h3 className="font-semibold text-ink flex items-center gap-1.5">
            <HelpCircle className="w-3.5 h-3.5 text-accent" /> Where things live
          </h3>
          <ul className="space-y-1.5 text-slate-600 leading-relaxed">
            <li>• <strong>Library:</strong> Saved excerpts, margin notes, full articles, and Markdown export.</li>
            <li>• <strong>Ideas:</strong> Thoughts scheduled to resurface tomorrow, next week, or next month.</li>
            <li>• <strong>Quiz &amp; Memory:</strong> End-of-chapter review questions and per-book context.</li>
          </ul>
          <div className="flex items-center gap-2 pt-2">
            <button
              type="button"
              onClick={onGoLibrary}
              className="px-2.5 py-1.5 rounded-md border border-stone-200 bg-paper hover:bg-stone-100 text-xs font-medium text-ink"
            >
              Go to Library
            </button>
            <button
              type="button"
              onClick={onOpenPdf}
              className="px-2.5 py-1.5 rounded-md border border-stone-200 bg-paper hover:bg-stone-100 text-xs font-medium text-ink"
            >
              Open PDF Reader
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
