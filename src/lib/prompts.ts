import type {
  DocumentMemory,
  QuizAttempt,
  QuizDraft,
  QuizType,
  RetrievalMode,
} from './types';
import { extractJsonFromText } from './llm';

const VALID_QUIZ_TYPES: QuizType[] = ['tradeoff', 'transfer', 'mechanism', 'critique'];

// Ban shallow recall/definition trivia stems (Deep Quiz Rule #1)
const SHALLOW_QUESTION_PATTERN =
  /^\s*(what is\b|what are\b|define\b|list\b|name the\b|state the\b|who wrote\b|when was\b)/i;

export function formatMemoryBlock(memory: DocumentMemory | null, maxChars = 2400): string {
  if (!memory) return '';
  const parts: string[] = [];

  if (memory.userGoal.trim()) {
    parts.push(`Reading goal: ${memory.userGoal.trim()}`);
  }
  if (memory.runningSummary.trim()) {
    parts.push(`Summary of studied sections so far:\n${memory.runningSummary.trim()}`);
  }
  if (memory.keyTerms.length > 0) {
    const terms = memory.keyTerms
      .slice(-12)
      .map((t) => `- ${t.term}: ${t.definition}`)
      .join('\n');
    parts.push(`Key terms established:\n${terms}`);
  }
  if (memory.confusionLog.length > 0) {
    const conf = memory.confusionLog
      .slice(-5)
      .map((c) => `- ${c.topic} (${c.anchor}): ${c.note}`)
      .join('\n');
    parts.push(`Earlier confusions / weak spots:\n${conf}`);
  }
  if (memory.recentAnchors.length > 0) {
    const anch = memory.recentAnchors
      .slice(-4)
      .map((a) => `- [${a.chapterOrPage}] ${a.takeaway}`)
      .join('\n');
    parts.push(`Recent takeaways:\n${anch}`);
  }

  if (parts.length === 0) return '';
  const joined = parts.join('\n\n');
  const capped = joined.length > maxChars ? `${joined.slice(0, maxChars).trim()}…` : joined;
  return `<doc_memory>\n${capped}\n</doc_memory>`;
}

export function buildExplainPrompt(input: {
  selectedText: string;
  surroundingContext?: string;
  chapterOrPage?: string;
  title?: string;
  memory?: DocumentMemory | null;
}): { system: string; user: string } {
  const memBlock = formatMemoryBlock(input.memory ?? null);
  const system = [
    'You are a sharp non-fiction study partner helping a reader deeply understand dense books, technical blogs, and newsletters.',
    'Explain clearly with mental models, intuition, concrete mechanisms, and key trade-offs.',
    'Structure briefly: (1) Core idea in plain language, (2) Why it works / mechanism, (3) Practical nuance, assumption, or trade-off.',
    'Be direct and concise — no filler intros.',
    memBlock,
  ]
    .filter(Boolean)
    .join('\n\n');

  const user = [
    input.title ? `Source: ${input.title}` : '',
    input.chapterOrPage ? `Location: ${input.chapterOrPage}` : '',
    `Highlighted passage:\n"""\n${input.selectedText}\n"""`,
    input.surroundingContext && input.surroundingContext.trim() !== input.selectedText.trim()
      ? `Immediate surrounding context:\n"""\n${input.surroundingContext.slice(0, 1500)}\n"""`
      : '',
    'Explain this passage deeply so it clicks.',
  ]
    .filter(Boolean)
    .join('\n\n');

  return { system, user };
}

export function buildSummarizePrompt(input: {
  selectedText: string;
  surroundingContext?: string;
  chapterOrPage?: string;
  title?: string;
  memory?: DocumentMemory | null;
}): { system: string; user: string } {
  const memBlock = formatMemoryBlock(input.memory ?? null);
  const system = [
    'You are a crisp non-fiction study partner.',
    'Distill the passage into high-signal bullet points: main claim, supporting mechanism/evidence, hidden assumptions or caveats, and one takeaway to remember.',
    'Preserve technical precision and terminology. Skip fluff.',
    memBlock,
  ]
    .filter(Boolean)
    .join('\n\n');

  const user = [
    input.title ? `Source: ${input.title}` : '',
    input.chapterOrPage ? `Location: ${input.chapterOrPage}` : '',
    `Passage to summarize:\n"""\n${input.selectedText}\n"""`,
    'Summarize the key points and underlying argument.',
  ]
    .filter(Boolean)
    .join('\n\n');

  return { system, user };
}

export function buildAgentSystemPrompt(input: {
  title: string;
  chapterOrPage: string;
  memory: DocumentMemory | null;
  retrievalMode: RetrievalMode;
  hasWebSearch: boolean;
}): string {
  const memBlock = formatMemoryBlock(input.memory);
  const rules: string[] = [
    'You are an agentic non-fiction study partner.',
    `Active source: "${input.title}" at location "${input.chapterOrPage}".`,
    'Follow this strict 3-tier escalation strategy:',
    '1. Tier 0 (Default): If the highlighted passage, surrounding window, and <doc_memory> are sufficient to answer accurately, answer IMMEDIATELY with zero tool calls.',
    '2. Tier 1 (Backward-first document context): If an earlier definition, symbol, assumption, or argument is missing, call get_previous_context first or search_doc(scope="backward"). Call read_section on promising hits. Use search_my_notes if the user references their own earlier notes or ideas.',
    input.hasWebSearch
      ? '3. Tier 2 (Final step or parallel): Only call web_search when the document does not contain the required external fact, prerequisite, or current benchmark. If a question clearly compares the document with external reality, you may call search_doc and web_search in parallel.'
      : '3. Tier 2 (web_search currently unconfigured): Answer from document context and briefly note if external verification would help.',
    'Cite exact locations (page numbers, section labels, or URLs) when referencing retrieved context.',
    'Keep answers clear, structured, and focused on mechanism, trade-offs, and precision.',
  ];

  if (input.retrievalMode === 'passage_only') {
    rules.push('MODE OVERRIDE: Answer ONLY using the provided passage and <doc_memory>. Do not call external tools.');
  } else if (input.retrievalMode === 'doc_and_web' && input.hasWebSearch) {
    rules.push('MODE OVERRIDE: The user explicitly requested checking both the document and external web context when helpful — you may invoke search_doc and web_search in parallel.');
  }

  return [...rules, memBlock].filter(Boolean).join('\n\n');
}

export function buildDeepQuizPrompt(input: {
  selectedText: string;
  aiResponse: string;
  chapterOrPage: string;
  memory?: DocumentMemory | null;
}): { system: string; user: string } {
  const memHints = input.memory?.confusionLog?.slice(-4)
    .map((c) => c.topic)
    .join(', ');

  const system = [
    'Generate 1 to 2 deep, higher-order non-fiction study questions based on the passage and explanation.',
    'STRICT RULES:',
    '1. BAN shallow recall/definition trivia. NEVER start a question with "What is", "What are", "Define", "List", "Name the", "State the", "Who wrote", or "When was".',
    '2. Every question MUST be one of these types: "tradeoff" (why not X? failure condition?), "transfer" (apply to a concrete new scenario), "mechanism" (if assumption A breaks, what breaks first and why?), or "critique" (hidden assumption or gap).',
    '3. Provide a grading rubric (`keyPoints`: 3 concise specific points required for a solid answer) and a short `hint`.',
    'Return ONLY a valid JSON object matching this exact schema:',
    '{"questions":[{"type":"tradeoff","question":"...","hint":"...","keyPoints":["...","...","..."],"sourceExcerpt":"..."}]}',
  ].join('\n');

  const user = [
    `Location: ${input.chapterOrPage}`,
    memHints ? `Learner weak spots to optionally connect: ${memHints}` : '',
    `Passage:\n"""\n${input.selectedText.slice(0, 1800)}\n"""`,
    `Explanation:\n"""\n${input.aiResponse.slice(0, 1800)}\n"""`,
  ]
    .filter(Boolean)
    .join('\n\n');

  return { system, user };
}

export function isShallowQuestion(question: string): boolean {
  return SHALLOW_QUESTION_PATTERN.test(question.trim());
}

export function parseDeepQuizResponse(raw: string, fallbackExcerpt = ''): QuizDraft[] {
  const parsed = extractJsonFromText<{ questions?: unknown[] } | unknown[]>(raw);
  if (!parsed) return [];

  const list = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed.questions)
      ? parsed.questions
      : [];

  const drafts: QuizDraft[] = [];
  for (let i = 0; i < list.length; i++) {
    const entry = list[i] as Partial<{
      type: string;
      question: string;
      hint: string;
      keyPoints: unknown[];
      sourceExcerpt: string;
    }>;
    const question = typeof entry?.question === 'string' ? entry.question.trim() : '';
    if (!question || question.length < 15) continue;
    if (isShallowQuestion(question)) continue;

    const rawType = typeof entry.type === 'string' ? entry.type.toLowerCase() : 'mechanism';
    const type: QuizType = VALID_QUIZ_TYPES.includes(rawType as QuizType)
      ? (rawType as QuizType)
      : 'mechanism';

    const keyPoints = Array.isArray(entry.keyPoints)
      ? entry.keyPoints.map((k) => String(k).trim()).filter(Boolean).slice(0, 6)
      : [];

    if (keyPoints.length === 0) continue;

    drafts.push({
      tempId: `draft-${Date.now().toString(36)}-${i}`,
      type,
      question,
      hint: typeof entry.hint === 'string' ? entry.hint.trim() : '',
      keyPoints,
      sourceExcerpt:
        typeof entry.sourceExcerpt === 'string' && entry.sourceExcerpt.trim()
          ? entry.sourceExcerpt.trim().slice(0, 320)
          : fallbackExcerpt.slice(0, 320),
      kept: true,
    });
  }

  return drafts.slice(0, 2);
}

export function buildRubricGraderPrompt(input: {
  question: string;
  keyPoints: string[];
  sourceExcerpt: string;
  userAnswer: string;
}): { system: string; user: string } {
  const system = [
    'You are a strict, constructive non-fiction study grader.',
    'Grade the learner\'s written answer strictly against the rubric `keyPoints`.',
    'Never hand out vague praise like "Great job!" — explicitly name which key points were covered and which were missed or imprecise.',
    'Assign `scoreLabel`: "solid" (covers almost all points accurately), "partial" (covers some, misses key nuance), or "missed" (misses core mechanism/trade-off).',
    'Return ONLY valid JSON matching:',
    '{"scoreLabel":"partial","coveredPoints":["..."],"missedPoints":["..."],"feedback":"2-4 crisp sentences explaining gaps and how to sharpen the answer."}',
  ].join('\n');

  const user = [
    `Question: ${input.question}`,
    `Source excerpt: """${input.sourceExcerpt.slice(0, 800)}"""`,
    `Rubric keyPoints:\n${input.keyPoints.map((p, i) => `${i + 1}. ${p}`).join('\n')}`,
    `Learner answer:\n"""\n${input.userAnswer}\n"""`,
  ].join('\n\n');

  return { system, user };
}

export function parseRubricGrade(raw: string, userAnswer: string): QuizAttempt {
  const parsed = extractJsonFromText<Partial<{
    scoreLabel: string;
    coveredPoints: unknown[];
    missedPoints: unknown[];
    feedback: string;
  }>>(raw);

  const label = parsed?.scoreLabel;
  const scoreLabel: QuizAttempt['scoreLabel'] =
    label === 'solid' || label === 'partial' || label === 'missed' ? label : 'partial';

  return {
    userAnswer,
    scoreLabel,
    coveredPoints: Array.isArray(parsed?.coveredPoints)
      ? parsed.coveredPoints.map((x) => String(x).trim()).filter(Boolean)
      : [],
    missedPoints: Array.isArray(parsed?.missedPoints)
      ? parsed.missedPoints.map((x) => String(x).trim()).filter(Boolean)
      : [],
    feedback:
      typeof parsed?.feedback === 'string' && parsed.feedback.trim()
        ? parsed.feedback.trim()
        : raw.trim().slice(0, 600) || 'Unable to parse structured feedback; compare your answer to the rubric below.',
    gradedAt: Date.now(),
  };
}

export function buildMemoryUpdatePrompt(input: {
  current: DocumentMemory | null;
  chapterOrPage: string;
  selectedText: string;
  aiResponse: string;
  myNote: string;
}): { system: string; user: string } {
  const system = [
    'Update a compact per-document study memory using the newly saved note/highlight.',
    'Keep `runningSummary` concise (under 120 words), cumulative, and strictly limited to studied sections — never speculate about unread parts.',
    'Extract up to 3 new `keyTerms` (`{ term, definition, anchor }`) if genuinely important.',
    'Add 1 item to `confusionLog` only if the learner\'s note reveals confusion or an open question.',
    'Return ONLY valid JSON matching:',
    '{"runningSummary":"...","newTerms":[{"term":"...","definition":"..."}],"takeaway":"one-sentence anchor","confusion":null | {"topic":"...","note":"..."}}',
  ].join('\n');

  const user = [
    input.current?.userGoal ? `Reading goal: ${input.current.userGoal}` : '',
    input.current?.runningSummary ? `Current summary:\n${input.current.runningSummary}` : 'Current summary: (empty)',
    `Newly saved section (${input.chapterOrPage}):`,
    `Highlight: """${input.selectedText.slice(0, 800)}"""`,
    `AI Explanation: """${input.aiResponse.slice(0, 800)}"""`,
    input.myNote ? `Learner note: """${input.myNote.slice(0, 500)}"""` : '',
  ]
    .filter(Boolean)
    .join('\n\n');

  return { system, user };
}

export function buildCopyablePrompt(input: {
  title: string;
  chapterOrPage: string;
  selectedText: string;
  surroundingContext?: string;
  question?: string;
  memory?: DocumentMemory | null;
}): string {
  const mem = formatMemoryBlock(input.memory ?? null);
  return [
    `I am studying "${input.title}" (${input.chapterOrPage || 'current section'}).`,
    mem,
    `Passage:\n"""\n${input.selectedText}\n"""`,
    input.surroundingContext && input.surroundingContext.trim() !== input.selectedText.trim()
      ? `Nearby context:\n"""\n${input.surroundingContext.slice(0, 1500)}\n"""`
      : '',
    input.question?.trim()
      ? `My question: ${input.question.trim()}`
      : 'Please explain the core mechanism, any hidden assumptions, and key trade-offs in this passage.',
  ]
    .filter(Boolean)
    .join('\n\n');
}
