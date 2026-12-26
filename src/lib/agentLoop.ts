import {
  chatCompletion,
  streamChat,
  UnsupportedToolsError,
  type ChatMessage,
  type ToolCall,
} from './llm';
import { AGENT_TOOL_DEFINITIONS, type DocumentProvider } from './tools';
import { runWebSearch } from './webSearch';
import type {
  LLMProfile,
  RetrievalMode,
  ToolTraceEvent,
  WebSearchSettings,
} from './types';

export interface RunAgentLoopOptions {
  profile: LLMProfile;
  systemPrompt: string;
  history: ChatMessage[];
  userMessage: string;
  docProvider: DocumentProvider;
  webSearchSettings: WebSearchSettings;
  enableTools: boolean;
  retrievalMode: RetrievalMode;
  maxSteps?: number;
  signal?: AbortSignal;
  onTrace?: (event: ToolTraceEvent) => void;
  onToken?: (delta: string, fullText: string) => void;
  fetchImpl?: typeof fetch;
}

export interface AgentLoopResult {
  answer: string;
  traces: ToolTraceEvent[];
  stepsUsed: number;
}

function safeParseArgs(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw || '{}') as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

async function executeSingleTool(
  call: ToolCall,
  docProvider: DocumentProvider,
  webSearchSettings: WebSearchSettings,
  fetchImpl?: typeof fetch
): Promise<{ message: ChatMessage; trace: ToolTraceEvent }> {
  const name = call.function.name as ToolTraceEvent['tool'];
  const args = safeParseArgs(call.function.arguments);
  const traceId = `tr-${call.id || Math.random().toString(36).slice(2, 8)}`;

  try {
    let payload: unknown;
    let summary = '';

    if (name === 'get_previous_context') {
      const units = Math.max(1, Math.min(4, Number(args.units ?? 2) || 2));
      const res = await docProvider.getPreviousContext(units);
      payload = res;
      summary = res.text ? `Loaded ${res.label} (${res.text.length} chars)` : 'No earlier context found';
    } else if (name === 'search_doc') {
      const query = String(args.query ?? '').trim();
      const scope = args.scope === 'all' ? 'all' : 'backward';
      const topK = Math.max(1, Math.min(8, Number(args.top_k ?? 4) || 4));
      const hits = await docProvider.searchDoc(query, scope, topK);
      payload = { scope, query, hits };
      summary = hits.length > 0
        ? `${hits.length} ${scope} hit(s) for "${query}"`
        : `No ${scope} hits for "${query}"`;
    } else if (name === 'read_section') {
      const idOrPage = String(args.id_or_page ?? '').trim();
      const radius = Math.max(0, Math.min(2, Number(args.radius ?? 0) || 0));
      const res = await docProvider.readSection(idOrPage, radius);
      payload = res;
      summary = res.text ? `Read ${res.label} (${res.text.length} chars)` : `Section "${idOrPage}" empty`;
    } else if (name === 'search_my_notes') {
      const query = String(args.query ?? '').trim();
      const scope = args.scope === 'all' ? 'all' : 'doc';
      const hits = await docProvider.searchMyNotes(query, scope);
      payload = { scope, query, hits };
      summary = `${hits.length} personal note/idea hit(s)`;
    } else if (name === 'web_search') {
      const query = String(args.query ?? '').trim();
      const maxResults = Math.max(1, Math.min(6, Number(args.max_results ?? 4) || 4));
      const res = await runWebSearch(query, webSearchSettings, maxResults, fetchImpl);
      payload = res;
      summary = !res.configured
        ? 'Web search unconfigured'
        : res.results.length > 0
          ? `${res.results.length} ${res.provider} result(s) for "${query}"`
          : res.message || `No results for "${query}"`;
    } else {
      payload = { error: `Unknown tool: ${name}` };
      summary = `Unknown tool: ${name}`;
    }

    return {
      message: {
        role: 'tool',
        tool_call_id: call.id,
        name,
        content: JSON.stringify(payload),
      },
      trace: { id: traceId, tool: name, args, status: 'done', summary },
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      message: {
        role: 'tool',
        tool_call_id: call.id,
        name,
        content: JSON.stringify({ error: msg }),
      },
      trace: { id: traceId, tool: name, args, status: 'error', summary: msg.slice(0, 120) },
    };
  }
}

export async function runAgentLoop(
  options: RunAgentLoopOptions
): Promise<AgentLoopResult> {
  const maxSteps = options.maxSteps ?? 4;
  const traces: ToolTraceEvent[] = [];
  const messages: ChatMessage[] = [
    { role: 'system', content: options.systemPrompt },
    ...options.history,
    { role: 'user', content: options.userMessage },
  ];

  const useTools =
    options.enableTools && options.retrievalMode !== 'passage_only';

  if (!useTools) {
    const answer = await streamChat({
      profile: options.profile,
      messages,
      signal: options.signal,
      fetchImpl: options.fetchImpl,
      onToken: (delta, full) => options.onToken?.(delta, full),
    });
    return { answer, traces, stepsUsed: 1 };
  }

  const toolsForMode =
    options.webSearchSettings.provider === 'none'
      ? AGENT_TOOL_DEFINITIONS.filter((t) => t.function.name !== 'web_search')
      : AGENT_TOOL_DEFINITIONS;

  let stepsUsed = 0;

  try {
    for (let step = 0; step < maxSteps; step++) {
      stepsUsed++;
      const res = await chatCompletion({
        profile: options.profile,
        messages,
        tools: toolsForMode,
        toolChoice: 'auto',
        signal: options.signal,
        fetchImpl: options.fetchImpl,
      });

      const toolCalls = res.message.tool_calls;
      if (!toolCalls || toolCalls.length === 0) {
        const finalAnswer = (res.message.content ?? '').trim();
        if (finalAnswer && options.onToken) {
          options.onToken(finalAnswer, finalAnswer);
        }
        return { answer: finalAnswer, traces, stepsUsed };
      }

      messages.push(res.message);

      // Emit running traces for all tool calls before executing in parallel
      for (const call of toolCalls) {
        const pending: ToolTraceEvent = {
          id: `tr-${call.id || Math.random().toString(36).slice(2, 8)}`,
          tool: call.function.name as ToolTraceEvent['tool'],
          args: safeParseArgs(call.function.arguments),
          status: 'running',
          summary: `Running ${call.function.name}…`,
        };
        options.onTrace?.(pending);
      }

      // Parallel tool execution via Promise.all (e.g. search_doc + web_search)
      const results = await Promise.all(
        toolCalls.map((call) =>
          executeSingleTool(
            call,
            options.docProvider,
            options.webSearchSettings,
            options.fetchImpl
          )
        )
      );

      for (const r of results) {
        traces.push(r.trace);
        options.onTrace?.(r.trace);
        messages.push(r.message);
      }
    }

    // Max steps reached: force final grounded synthesis without tools
    messages.push({
      role: 'user',
      content: 'Synthesize your best final answer now using the context gathered above.',
    });
    const finalAnswer = await streamChat({
      profile: options.profile,
      messages,
      signal: options.signal,
      fetchImpl: options.fetchImpl,
      onToken: (delta, full) => options.onToken?.(delta, full),
    });
    return { answer: finalAnswer, traces, stepsUsed: stepsUsed + 1 };
  } catch (err) {
    if (err instanceof UnsupportedToolsError) {
      // Graceful fallback for endpoints/models that reject function calling
      const answer = await streamChat({
        profile: options.profile,
        messages: [
          { role: 'system', content: options.systemPrompt },
          ...options.history,
          { role: 'user', content: options.userMessage },
        ],
        signal: options.signal,
        fetchImpl: options.fetchImpl,
        onToken: (delta, full) => options.onToken?.(delta, full),
      });
      return { answer, traces, stepsUsed: 1 };
    }
    throw err;
  }
}
