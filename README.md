# Sharan's LLM

A personal AI workspace: a full chat assistant that researches the web, creates images, runs Python on your data,
writes Excel/Word/PDF files, remembers you across chats and keeps a searchable chat history.

**Live:** https://sharans-llm.vercel.app

## Two ways it runs

| | Hosted link (anyone) | On Sharan's PC |
| --- | --- | --- |
| Open | https://sharans-llm.vercel.app | `node start.mjs`, then http://127.0.0.1:5555 |
| Models | Free Pollinations cloud model | 25+ free models through the local Our Free Model gateway, with automatic fallback |
| Chats & memory | Saved in the visitor's own browser | Saved on disk in `~/.ofm-chat/` |
| Images | Free, one per ~45 s | Free, or better models with a Pollinations key |
| Video | No | Yes, with a Pollinations key |

To use the PC's models from the hosted link on the same computer, open `https://sharans-llm.vercel.app/?pc=1` once
while `start.mjs` is running, and allow local network access when Chrome asks. You can also turn this on in Settings.

## Features

- **Tools the model calls on its own:** web search (Tavily key optional, else DuckDuckGo, then Wikipedia), web page reading,
  image generation, video generation (key needed), a Python sandbox (Pyodide: pandas, numpy, matplotlib, scikit-learn,
  openpyxl, python-docx, fpdf2…), file creation, memory save and delete, past-chat search.
- **Attachments:** text, code, CSV, PDF, images, and Excel or Word files (opened by Python).
- **Chat UX:** streaming replies, thinking view, maths (KaTeX), code highlighting with copy, voice input, read aloud,
  edit and regenerate, auto-titled chats, search, rename and delete, mobile layout, light and dark themes.

## Project layout

| Path | Purpose |
| --- | --- |
| `start.mjs` | PC launcher: starts Our Free Model, serves the app, relays model calls (key stays on the PC), disk storage, server tools |
| `server/web-tools.mjs` | Web search and page reading, shared by the PC and Vercel |
| `api/tools/*.js` | Vercel serverless functions for search and page reading (same-origin only, rate-limited) |
| `public/` | The app: `index.html`, `styles.css`, `app.js` (UI and agent loop), `tools.js`, `llm.js`, `api.js` (PC or cloud backend), `python-worker.js`, `attachments.js`, `markdown.js` |

## Deploy

```powershell
npx vercel deploy --prod
```

Static files come from `public/`, and functions from `api/`. No build step.
