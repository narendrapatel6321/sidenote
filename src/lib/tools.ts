import type { ToolDefinition } from './llm';
import type { SearchHit } from './types';
import type { PersonalNoteHit } from './db';

export interface DocumentProvider {
  getPreviousContext: (units: number) => Promise<{
    label: string;
    text: string;
  }>;
  searchDoc: (query: string, scope: 'backward' | 'all', topK: number) => Promise<SearchHit[]>;
  readSection: (idOrPage: string, radius: number) => Promise<{
    label: string;
    text: string;
  }>;
  searchMyNotes: (query: string, scope: 'doc' | 'all') => Promise<PersonalNoteHit[]>;
}

export const AGENT_TOOL_DEFINITIONS: ToolDefinition[] = [
  {
    type: 'function',
    function: {
      name: 'get_previous_context',
      description:
        'Read immediately preceding paragraphs (webpage) or pages (PDF) right before the highlighted passage. Call this first when an excerpt references something defined just above.',
      parameters: {
        type: 'object',
        properties: {
          units: {
            type: 'number',
            description: 'Number of preceding chunks/pages to retrieve (1 to 4).',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_doc',
      description:
        'Search the active document using BM25 keyword ranking. Defaults to scope="backward" (earlier pages/sections only). Use scope="all" only if backward search misses or the user asks about the whole document.',
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: 'Focused technical terms or concept phrase to locate.',
          },
          scope: {
            type: 'string',
            enum: ['backward', 'all'],
            description: 'Search earlier context only ("backward", default) or entire document ("all").',
          },
          top_k: {
            type: 'number',
            description: 'Maximum number of ranked snippets (default 4).',
          },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_section',
      description:
        'Read the full text of a specific section ID (e.g. "sec-2") or PDF page (e.g. "p-12" or "12") discovered via search_doc.',
      parameters: {
        type: 'object',
        properties: {
          id_or_page: {
            type: 'string',
            description: 'Section ID or PDF page number to read.',
          },
          radius: {
            type: 'number',
            description: 'Optional neighbor pages/sections around the target (0 to 2).',
          },
        },
        required: ['id_or_page'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_my_notes',
      description:
        'Search the learner\'s own saved highlights, personal Markdown notes, and captured ideas in IndexedDB to connect current reading to past insights.',
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: 'Concept or keywords to look up in personal notes/ideas.',
          },
          scope: {
            type: 'string',
            enum: ['doc', 'all'],
            description: 'Current document only ("doc", default) or entire library ("all").',
          },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'web_search',
      description:
        'Final-step external web search for prerequisites, papers, current facts, or comparisons not covered by the document. May be invoked in parallel with search_doc for hybrid comparison questions.',
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: 'Crisp search query for external context.',
          },
          max_results: {
            type: 'number',
            description: 'Maximum results (1 to 6, default 4).',
          },
        },
        required: ['query'],
      },
    },
  },
];
