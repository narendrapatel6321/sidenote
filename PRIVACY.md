# Privacy Policy — Sidenote

**Effective Date:** December 26, 2026  
**Developer:** Narendra Kumar  
**Extension:** Sidenote — Quiet Reading & Margin Notes (Manifest V3)

## Summary
Sidenote is **local-first** and has **no developer-operated backend, no analytics, no ads, and no telemetry**. Your notes, highlights, reading memory, ideas, recent history, PDFs, and API keys stay on your device unless you explicitly send a request to a third-party service you configure.

## Data Stored Locally on Your Device
- **Extension settings & API keys (`chrome.storage.local`):** Your chosen AI provider profile URL, model name, API key, optional web search key, theme preference, and optional Google Drive OAuth client ID/token.
- **Recent History (`chrome.storage.local`):** A rolling local list of your last 10 inline or Side Panel lookups (not synced to Google Drive; clearable anytime with **Clear**).
- **Library, Ideas, Sealed Questions & Reading Memory (`IndexedDB`):** Saved excerpts, full saved articles, personal notes, tags, quiz questions/attempts, and per-document memory.
- **Local PDF cache (`IndexedDB`):** Text extracted from PDFs you open in Sidenote's built-in reader. PDFs never leave your device and are never included in Google Drive sync.

## Data Sent to Third-Party Services (Only When You Configure & Trigger Them)
1. **Your AI Provider (e.g., Gemini AI Studio, Groq, OpenRouter, OpenAI, or local Ollama):** When you click **Explain**, **Summarize**, **Ask**, save a note with memory update enabled, grade a quiz answer, or generate review questions, Sidenote sends the highlighted passage, relevant surrounding document context, and your prompt directly from your browser to the endpoint URL you configured using your own API key. Requests are governed by that provider's privacy policy. *(If you use local Ollama on `localhost`, data never leaves your machine.)*
2. **Optional Web Search Provider (Exa, Tavily, Brave Search, or Serper):** Only when you configure a search API key and a follow-up question escalates to web search, the search query is sent directly to that provider.
3. **Optional Google Drive Sync:** Only if you connect your own Google Cloud OAuth Client ID and trigger sync, Sidenote uses the restricted `drive.file` scope to read/write **only** the backup files it creates (`study-companion-sync.json` and, if enabled, `study-companion-notes.md`). PDFs, API keys, and Recent History are never uploaded.

## Data Sidenote Does NOT Collect
- No browsing history tracking or background page scraping.
- No cookies, passwords, payment info, or authentication tokens from websites you visit.
- No analytics, crash reporting, fingerprinting, or advertising identifiers.
- No sale or transfer of user data to third parties.

## Deleting Your Data
You can clear Recent History inside the Side Panel, delete individual notes/ideas/sources in **Library**, export or wipe all local data in **Library → Settings**, or uninstall the extension to remove all locally stored data from your browser.

## Contact
Questions or privacy requests: open an issue on the project's GitHub repository (`https://github.com/narendrapatel6321/sidenote/issues`).
