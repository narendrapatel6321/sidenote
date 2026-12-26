import { useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Globe,
  BookOpen,
  History,
  NotebookPen,
  Search,
  AlertCircle,
  Loader2,
  CheckCircle2,
} from 'lucide-react';
import type { ToolTraceEvent } from '../lib/types';

function iconForTool(tool: ToolTraceEvent['tool']) {
  switch (tool) {
    case 'get_previous_context':
      return <History className="w-3 h-3" />;
    case 'search_doc':
      return <Search className="w-3 h-3" />;
    case 'read_section':
      return <BookOpen className="w-3 h-3" />;
    case 'search_my_notes':
      return <NotebookPen className="w-3 h-3" />;
    case 'web_search':
      return <Globe className="w-3 h-3" />;
  }
}

function labelForTool(tool: ToolTraceEvent['tool']): string {
  switch (tool) {
    case 'get_previous_context':
      return 'Earlier Context';
    case 'search_doc':
      return 'Search Doc';
    case 'read_section':
      return 'Read Section';
    case 'search_my_notes':
      return 'My Notes';
    case 'web_search':
      return 'Web Search';
  }
}

export function ToolTrace({ traces }: { traces: ToolTraceEvent[] }) {
  const [open, setOpen] = useState(false);
  if (traces.length === 0) return null;

  const runningCount = traces.filter((t) => t.status === 'running').length;

  return (
    <div className="mb-2 rounded-lg border border-zinc-200 bg-zinc-50/80 text-[11px]">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center justify-between px-2.5 py-1.5 text-zinc-600 hover:text-zinc-900"
      >
        <span className="flex items-center gap-1.5 font-medium">
          {runningCount > 0 ? (
            <Loader2 className="w-3 h-3 animate-spin text-accent" />
          ) : (
            <CheckCircle2 className="w-3 h-3 text-accent" />
          )}
          {runningCount > 0
            ? `Escalating (${runningCount} active tool call${runningCount > 1 ? 's' : ''})…`
            : `Used ${traces.length} retrieval step${traces.length > 1 ? 's' : ''}`}
        </span>
        {open ? (
          <ChevronDown className="w-3.5 h-3.5" />
        ) : (
          <ChevronRight className="w-3.5 h-3.5" />
        )}
      </button>

      {open && (
        <div className="border-t border-zinc-200 px-2.5 py-1.5 space-y-1">
          {traces.map((t) => (
            <div
              key={t.id}
              className="flex items-start gap-1.5 text-zinc-600 leading-snug"
            >
              <span className="mt-0.5 text-accent shrink-0">
                {t.status === 'error' ? (
                  <AlertCircle className="w-3 h-3 text-amber-600" />
                ) : t.status === 'running' ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : (
                  iconForTool(t.tool)
                )}
              </span>
              <div className="min-w-0">
                <span className="font-semibold text-zinc-800">
                  {labelForTool(t.tool)}
                </span>{' '}
                <span className="text-zinc-500">{t.summary}</span>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
