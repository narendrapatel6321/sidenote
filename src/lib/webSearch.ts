import type { WebSearchResult, WebSearchSettings } from './types';

export interface WebSearchResponse {
  configured: boolean;
  provider: WebSearchSettings['provider'];
  results: WebSearchResult[];
  message?: string;
}

export async function runWebSearch(
  query: string,
  settings: WebSearchSettings,
  maxResults = 4,
  fetchImpl: typeof fetch = fetch
): Promise<WebSearchResponse> {
  if (settings.provider === 'none' || !settings.apiKey.trim()) {
    return {
      configured: false,
      provider: settings.provider,
      results: [],
      message:
        'web_search is not configured yet. Add an Exa (recommended), Tavily, Brave, or Serper API key in Library → Settings to enable external search.',
    };
  }

  const key = settings.apiKey.trim();
  const limit = Math.max(1, Math.min(8, maxResults));

  try {
    if (settings.provider === 'exa') {
      const res = await fetchImpl('https://api.exa.ai/search', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': key,
        },
        body: JSON.stringify({
          query,
          numResults: limit,
          type: 'auto',
          contents: {
            highlights: { numSentences: 3 },
          },
        }),
      });
      if (!res.ok) throw new Error(`Exa error (${res.status}): ${(await res.text()).slice(0, 180)}`);
      const data = (await res.json()) as {
        results?: { title?: string; url?: string; highlights?: string[]; text?: string }[];
      };
      return {
        configured: true,
        provider: 'exa',
        results: (data.results ?? []).map((r) => ({
          title: r.title || r.url || 'Untitled',
          url: r.url || '',
          snippet: (r.highlights?.join(' ') || r.text || '').slice(0, 420),
        })),
      };
    }

    if (settings.provider === 'tavily') {
      const res = await fetchImpl('https://api.tavily.com/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          api_key: key,
          query,
          max_results: limit,
          search_depth: 'basic',
        }),
      });
      if (!res.ok) throw new Error(`Tavily error (${res.status}): ${(await res.text()).slice(0, 180)}`);
      const data = (await res.json()) as {
        results?: { title?: string; url?: string; content?: string }[];
      };
      return {
        configured: true,
        provider: 'tavily',
        results: (data.results ?? []).map((r) => ({
          title: r.title || r.url || 'Untitled',
          url: r.url || '',
          snippet: (r.content || '').slice(0, 420),
        })),
      };
    }

    if (settings.provider === 'brave') {
      const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${limit}`;
      const res = await fetchImpl(url, {
        headers: {
          Accept: 'application/json',
          'X-Subscription-Token': key,
        },
      });
      if (!res.ok) throw new Error(`Brave Search error (${res.status}): ${(await res.text()).slice(0, 180)}`);
      const data = (await res.json()) as {
        web?: { results?: { title?: string; url?: string; description?: string }[] };
      };
      return {
        configured: true,
        provider: 'brave',
        results: (data.web?.results ?? []).map((r) => ({
          title: r.title || r.url || 'Untitled',
          url: r.url || '',
          snippet: (r.description || '').slice(0, 420),
        })),
      };
    }

    // Serper
    const res = await fetchImpl('https://google.serper.dev/search', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-API-KEY': key,
      },
      body: JSON.stringify({ q: query, num: limit }),
    });
    if (!res.ok) throw new Error(`Serper error (${res.status}): ${(await res.text()).slice(0, 180)}`);
    const data = (await res.json()) as {
      organic?: { title?: string; link?: string; snippet?: string }[];
    };
    return {
      configured: true,
      provider: 'serper',
      results: (data.organic ?? []).map((r) => ({
        title: r.title || r.link || 'Untitled',
        url: r.link || '',
        snippet: (r.snippet || '').slice(0, 420),
      })),
    };
  } catch (err) {
    return {
      configured: true,
      provider: settings.provider,
      results: [],
      message: err instanceof Error ? err.message : String(err),
    };
  }
}
