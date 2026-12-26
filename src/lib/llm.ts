import type { LLMProfile } from './types';

export interface ToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  name?: string;
  tool_call_id?: string;
  tool_calls?: ToolCall[];
}

export interface ToolDefinition {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export class RateLimitError extends Error {
  retryAfterSeconds: number;
  profileName: string;

  constructor(message: string, retryAfterSeconds: number, profileName: string) {
    super(message);
    this.name = 'RateLimitError';
    this.retryAfterSeconds = retryAfterSeconds;
    this.profileName = profileName;
  }
}

export class UnsupportedToolsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnsupportedToolsError';
  }
}

function buildCompletionsUrl(baseUrl: string): string {
  const clean = baseUrl.trim().replace(/\/+$/, '');
  if (clean.endsWith('/chat/completions')) return clean;
  return `${clean}/chat/completions`;
}

function buildHeaders(profile: LLMProfile): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (profile.apiKey.trim()) {
    headers.Authorization = `Bearer ${profile.apiKey.trim()}`;
  }
  return headers;
}

function parseRetryAfter(res: Response): number {
  const raw = res.headers.get('Retry-After');
  if (!raw) return 60;
  const num = Number(raw);
  if (Number.isFinite(num) && num > 0) return Math.ceil(num);
  const dateMs = Date.parse(raw);
  if (Number.isFinite(dateMs)) {
    return Math.max(5, Math.ceil((dateMs - Date.now()) / 1000));
  }
  return 60;
}

async function handleErrorResponse(res: Response, profile: LLMProfile): Promise<never> {
  const body = await res.text().catch(() => '');
  let detail = body.slice(0, 320);
  try {
    const parsed = JSON.parse(body) as { error?: { message?: string } };
    if (parsed.error?.message) detail = parsed.error.message;
  } catch {
    // keep raw text slice
  }

  if (res.status === 429) {
    const retryAfter = parseRetryAfter(res);
    throw new RateLimitError(
      `Rate limited (429) on "${profile.name}". Retry in ~${retryAfter}s or switch to another provider profile.`,
      retryAfter,
      profile.name
    );
  }

  if (
    res.status === 400 &&
    /tool|function.?call/i.test(detail)
  ) {
    throw new UnsupportedToolsError(detail);
  }

  throw new Error(`LLM request failed (${res.status}) on "${profile.name}": ${detail || res.statusText}`);
}

export interface ChatCompletionOptions {
  profile: LLMProfile;
  messages: ChatMessage[];
  tools?: ToolDefinition[];
  toolChoice?: 'auto' | 'none';
  temperature?: number;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}

export interface ChatCompletionResult {
  message: ChatMessage;
  finishReason: string | null;
}

export async function chatCompletion(
  options: ChatCompletionOptions
): Promise<ChatCompletionResult> {
  const fetchFn = options.fetchImpl ?? fetch;
  const url = buildCompletionsUrl(options.profile.baseUrl);
  const payload: Record<string, unknown> = {
    model: options.profile.model.trim(),
    messages: options.messages,
    temperature: options.temperature ?? 0.3,
    stream: false,
  };
  if (options.tools && options.tools.length > 0) {
    payload.tools = options.tools;
    payload.tool_choice = options.toolChoice ?? 'auto';
  }

  const res = await fetchFn(url, {
    method: 'POST',
    headers: buildHeaders(options.profile),
    body: JSON.stringify(payload),
    signal: options.signal,
  });

  if (!res.ok) {
    await handleErrorResponse(res, options.profile);
  }

  const data = (await res.json()) as {
    choices?: { message?: ChatMessage; finish_reason?: string | null }[];
  };
  const choice = data.choices?.[0];
  if (!choice?.message) {
    throw new Error(`Empty response from "${options.profile.name}".`);
  }
  return {
    message: {
      role: 'assistant',
      content: choice.message.content ?? '',
      tool_calls: choice.message.tool_calls,
    },
    finishReason: choice.finish_reason ?? null,
  };
}

export interface StreamChatOptions {
  profile: LLMProfile;
  messages: ChatMessage[];
  temperature?: number;
  signal?: AbortSignal;
  onToken: (delta: string, fullText: string) => void;
  fetchImpl?: typeof fetch;
}

export async function streamChat(options: StreamChatOptions): Promise<string> {
  const fetchFn = options.fetchImpl ?? fetch;
  const url = buildCompletionsUrl(options.profile.baseUrl);
  const res = await fetchFn(url, {
    method: 'POST',
    headers: buildHeaders(options.profile),
    body: JSON.stringify({
      model: options.profile.model.trim(),
      messages: options.messages,
      temperature: options.temperature ?? 0.3,
      stream: true,
    }),
    signal: options.signal,
  });

  if (!res.ok) {
    await handleErrorResponse(res, options.profile);
  }

  if (!res.body) {
    const data = (await res.json()) as {
      choices?: { message?: { content?: string } }[];
    };
    const text = data.choices?.[0]?.message?.content ?? '';
    if (text) options.onToken(text, text);
    return text;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let fullText = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || !line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (payload === '[DONE]') continue;
      try {
        const parsed = JSON.parse(payload) as {
          choices?: { delta?: { content?: string }; message?: { content?: string } }[];
        };
        const delta =
          parsed.choices?.[0]?.delta?.content ??
          parsed.choices?.[0]?.message?.content ??
          '';
        if (delta) {
          fullText += delta;
          options.onToken(delta, fullText);
        }
      } catch {
        // Ignore partial/keep-alive chunks
      }
    }
  }

  return fullText;
}

export async function testConnection(profile: LLMProfile): Promise<{
  ok: boolean;
  latencyMs: number;
  message: string;
}> {
  const start = Date.now();
  try {
    const result = await chatCompletion({
      profile,
      messages: [{ role: 'user', content: 'Reply with exactly: OK' }],
      temperature: 0,
    });
    const latencyMs = Date.now() - start;
    const reply = (result.message.content ?? '').trim().slice(0, 60);
    return {
      ok: true,
      latencyMs,
      message: `Connected (${latencyMs}ms): "${reply || 'OK'}"`,
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - start,
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

export function extractJsonFromText<T>(raw: string): T | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const candidates: string[] = [trimmed];

  // Fenced code block extraction
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch?.[1]) {
    candidates.unshift(fenceMatch[1].trim());
  }

  // Balanced outer object/array slice
  const firstObj = trimmed.indexOf('{');
  const lastObj = trimmed.lastIndexOf('}');
  if (firstObj >= 0 && lastObj > firstObj) {
    candidates.push(trimmed.slice(firstObj, lastObj + 1));
  }
  const firstArr = trimmed.indexOf('[');
  const lastArr = trimmed.lastIndexOf(']');
  if (firstArr >= 0 && lastArr > firstArr) {
    candidates.push(trimmed.slice(firstArr, lastArr + 1));
  }

  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate) as T;
    } catch {
      // try next candidate
    }
  }
  return null;
}
