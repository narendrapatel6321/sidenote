import type {
  DocumentMemory,
  IdeaNote,
  QuizQuestion,
  SavedItem,
  Source,
} from './types';

function quoteBlock(text: string): string {
  return text
    .trim()
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n');
}

function escapeYaml(str: string): string {
  return `"${str.replace(/"/g, '\\"')}"`;
}

export function exportStudyMarkdown(input: {
  title?: string;
  sources: Source[];
  items: SavedItem[];
  questions: QuizQuestion[];
  memories?: DocumentMemory[];
  ideas?: IdeaNote[];
}): string {
  const exportedDate = new Date().toISOString().slice(0, 10);
  const allTags = new Set<string>();
  input.items.forEach((i) => i.tags.forEach((t) => allTags.add(t)));
  input.ideas?.forEach((i) => i.tags.forEach((t) => allTags.add(t)));

  const lines: string[] = [
    '---',
    `title: ${escapeYaml(input.title || 'Sidenote Export')}`,
    `exported: ${exportedDate}`,
    `sources: ${input.sources.length}`,
    `notes: ${input.items.length}`,
    `questions: ${input.questions.length}`,
    `ideas: ${input.ideas?.length ?? 0}`,
    ...(allTags.size > 0
      ? [`tags: [${Array.from(allTags).sort().map(escapeYaml).join(', ')}]`]
      : []),
    '---',
    '',
    `# ${input.title || 'Sidenote Export'}`,
    '',
  ];

  const sourceMap = new Map(input.sources.map((s) => [s.id, s]));
  const itemsBySource = new Map<string, SavedItem[]>();
  for (const item of input.items) {
    const arr = itemsBySource.get(item.sourceId) ?? [];
    arr.push(item);
    itemsBySource.set(item.sourceId, arr);
  }

  const questionsBySource = new Map<string, QuizQuestion[]>();
  for (const q of input.questions) {
    const arr = questionsBySource.get(q.sourceId) ?? [];
    arr.push(q);
    questionsBySource.set(q.sourceId, arr);
  }

  const memoryBySource = new Map<string, DocumentMemory>();
  for (const mem of input.memories ?? []) {
    memoryBySource.set(mem.sourceId, mem);
  }

  const activeSourceIds = new Set<string>([
    ...itemsBySource.keys(),
    ...questionsBySource.keys(),
  ]);

  for (const sourceId of activeSourceIds) {
    const source = sourceMap.get(sourceId);
    const sourceTitle =
      source?.title ||
      itemsBySource.get(sourceId)?.[0]?.sourceTitle ||
      'Untitled Source';
    lines.push(`## ${sourceTitle}`);
    if (source?.url && !source.url.startsWith('pdf://')) {
      lines.push(`Source: ${source.url}`);
    }
    lines.push('');

    const mem = memoryBySource.get(sourceId);
    if (mem && (mem.userGoal || mem.runningSummary)) {
      lines.push('### Document Memory');
      if (mem.userGoal) lines.push(`- **Goal:** ${mem.userGoal}`);
      if (mem.runningSummary) lines.push(`- **Summary:** ${mem.runningSummary}`);
      if (mem.keyTerms.length > 0) {
        lines.push('- **Key Terms:**');
        for (const t of mem.keyTerms) {
          lines.push(`  - **${t.term}:** ${t.definition}`);
        }
      }
      lines.push('');
    }

    // Group items by chapter/page
    const sourceItems = itemsBySource.get(sourceId) ?? [];
    const byChapter = new Map<string, SavedItem[]>();
    for (const item of sourceItems) {
      const ch = item.chapterOrPage || 'General';
      const arr = byChapter.get(ch) ?? [];
      arr.push(item);
      byChapter.set(ch, arr);
    }

    for (const [chapter, chItems] of byChapter) {
      lines.push(`### ${chapter}`);
      lines.push('');
      for (const item of chItems) {
        if (item.actionType === 'full_article' && item.fullText) {
          lines.push('#### Saved Full Article');
          if (item.tags.length > 0) {
            lines.push(`Tags: ${item.tags.map((t) => `#${t}`).join(' ')}`);
          }
          lines.push('');
          lines.push(item.fullText);
          lines.push('');
        } else {
          if (item.selectedText) {
            lines.push(quoteBlock(item.selectedText));
            lines.push('');
          }
          if (item.aiResponse) {
            lines.push(`**Study Note (${item.actionType}):**`);
            lines.push('');
            lines.push(item.aiResponse);
            lines.push('');
          }
        }
        if (item.myNote) {
          lines.push(`**My Thoughts:** ${item.myNote}`);
          lines.push('');
        }
        if (item.tags.length > 0 && item.actionType !== 'full_article') {
          lines.push(`Tags: ${item.tags.map((t) => `#${t}`).join(' ')}`);
          lines.push('');
        }
        lines.push('---');
        lines.push('');
      }
    }

    const sourceQuestions = questionsBySource.get(sourceId) ?? [];
    if (sourceQuestions.length > 0) {
      lines.push('### Deep Quiz Bank');
      lines.push('');
      for (const q of sourceQuestions) {
        lines.push(`- **[${q.type}] (${q.chapterOrPage})** ${q.question}`);
        if (q.hint) lines.push(`  - *Hint:* ${q.hint}`);
        if (q.keyPoints.length > 0) {
          lines.push('  - *Rubric Key Points:*');
          for (const kp of q.keyPoints) lines.push(`    - ${kp}`);
        }
        if (q.lastAttempt) {
          lines.push(
            `  - *Last Attempt (${q.lastAttempt.scoreLabel}):* ${q.lastAttempt.feedback}`
          );
        }
      }
      lines.push('');
    }
  }

  const ideas = input.ideas ?? [];
  if (ideas.length > 0) {
    lines.push('## Ideas & Reflections');
    lines.push('');
    for (const idea of ideas) {
      const revisit = idea.revisitAt
        ? ` · Revisit: ${new Date(idea.revisitAt).toISOString().slice(0, 10)}`
        : '';
      lines.push(`### ${idea.title || 'Untitled Idea'} (${idea.status}${revisit})`);
      if (idea.sourceTitle) {
        lines.push(`*Sparked by:* ${idea.sourceTitle}${idea.chapterOrPage ? ` (${idea.chapterOrPage})` : ''}`);
      }
      if (idea.linkedExcerpt) {
        lines.push('');
        lines.push(quoteBlock(idea.linkedExcerpt));
      }
      lines.push('');
      lines.push(idea.body);
      if (idea.tags.length > 0) {
        lines.push('');
        lines.push(`Tags: ${idea.tags.map((t) => `#${t}`).join(' ')}`);
      }
      lines.push('');
    }
  }

  return lines.join('\n').trim() + '\n';
}

export function downloadTextFile(
  filename: string,
  content: string,
  mimeType = 'text/markdown;charset=utf-8'
): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
