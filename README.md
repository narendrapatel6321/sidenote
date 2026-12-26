# Sidenote

A calm, local-first browser extension for reading and studying **non-fiction blogs, newsletters, and PDFs** on **Brave, Chrome, Edge, and Vivaldi** (Manifest V3).

No backend. No accounts. No tracking. Bring your own API key (Gemini AI Studio, Groq, OpenRouter, OpenAI, or local **Ollama**).

![Sidenote inline margin card](store-assets/screenshot-1-inline-light.png)

## Features
- **Inline floating margin notes:** Highlight any passage to open a quiet floating card right beside the text (`Explain`, `Summarize`, `Ask`, `Idea`). Minimizes to a small corner pill when idle.
- **Smart context:** Follow-up questions start with the highlighted passage, look backward in the same article or PDF when needed, check your saved notes, and only call web search if you configure one.
- **Offline PDF Reader:** Built-in local `PDF.js` viewer (zero external CDNs) with Table of Contents, page indexing, scanned-PDF detection, and inline notes.
- **Recent History (last 10 lookups):** Inline card lookups and Side Panel requests appear automatically in the Side Panel with source links and a quick preview (**Open source** / **Save to Library**).
- **Sealed review questions:** Drafts 1–2 higher-order questions (`trade-off`, `transfer`, `mechanism`, `critique`) while you read — hidden until you open **Library → Quiz**.
- **Library, Ideas & Full Articles:** Save notes, thoughts, full cleaned articles, and snoozable ideas (`Alt+Shift+I`). Export to **Obsidian Markdown** or JSON anytime.
- **Light & Dark modes:** Follows `System`, warm editorial `Light`, or crisp slate `Dark` (PDF pages stay white).

| Guide (Light) | Recent History & Preview (Dark) |
| --- | --- |
| ![Sidenote Guide](store-assets/screenshot-2-guide-light.png) | ![Sidenote Dark Side Panel](store-assets/screenshot-4-history-dark.png) |

## Install

### Option 1: Pre-built zip (no coding needed)
1. Download `sidenote-v1.1.0.zip` from **Releases** and unzip it to a folder you'll keep.
2. Open `brave://extensions`, `chrome://extensions`, or `edge://extensions` and enable **Developer mode**.
3. Click **Load unpacked** and select the unzipped folder (containing `manifest.json`).
4. Pin **Sidenote** from the toolbar puzzle icon if you like. The 1-minute **Guide** opens automatically on first install.

### Option 2: Build from source
```bash
npm install
npm run typecheck
npm run build
```
Then load the generated `dist/` folder via **Load unpacked**.

## Quick Setup
Saving highlights, full articles, and ideas works **without an API key**. To turn on AI explanations:
1. Open **Library → Settings**.
2. Pick a provider preset (**Gemini AI Studio**, **Groq**, **OpenRouter**, **OpenAI**, or **Ollama**) and paste your key.
3. Keys stay strictly in `chrome.storage.local` on your device.

## Optional Google Drive Sync
1. Enable the **Google Drive API** in Google Cloud Console and create an **OAuth 2.0 Client ID** (Web application).
2. Add the exact `chromiumapp.org` redirect URI shown under **Library → Settings → Advanced → Google Drive**.
3. Paste your Client ID and click **Sync now**. *(PDFs, API keys, and Recent History are never uploaded.)*

## Privacy & License
- Local-first, zero tracking, zero developer servers. See [PRIVACY.md](PRIVACY.md).
- Released under the [MIT License](LICENSE) © 2026 Narendra Kumar.
