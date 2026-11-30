# Cortex — local-first second brain

Cortex is a desktop app (Electron + TypeScript + React) that indexes your local notes and documents
and gives you hybrid search, grounded RAG chat with verifiable citations, a Markdown editor with
backlinks, and an interactive knowledge graph. Everything runs on your machine: the database,
search index, and the default demo models. No Python, Rust, Docker, or native compilation.

![Cortex icon](resources/icon.png)

## Features

| Area | What you get |
|---|---|
| Ingestion | Watched folders (real-time, debounced), Markdown with YAML frontmatter, `#tags`, `[[wikilinks]]` (`[[Note\|Alias]]`, `[[Note#Heading]]`), PDF (page-accurate), DOCX, plain text and source code, web clipper with SSRF protection. SHA-256 change detection, crash-safe persistent job queue with retries, worker-thread parsing/embedding. |
| Search | SQLite FTS5 BM25 (phrases, `AND`, `OR`, `-exclude`, prefix, Romanian diacritics) + cosine vector search over `Float32Array`s, fused with weighted Reciprocal Rank Fusion. Every result shows its lexical rank, vector rank, and RRF score. Filters: type, folder, tag, date range, frontmatter field. |
| Chat | Token streaming with Stop, multi-turn history, strict grounding mode, inline `[n]` citations that open a Source Inspector at the exact passage / PDF page range, scope to folders / tags / pinned documents, retrieval trace with the (rewritten) query and scores. At most 2 chunks per document by default (configurable), so one long PDF cannot crowd out other notes. Each answer has *Copy* (Markdown with sources), *Regenerate*, and *Save as note* (citations become `[[wikilinks]]`). |
| Notes | CodeMirror editor with `[[` and `#` autocomplete, live preview (GFM, KaTeX, highlighted code, Mermaid, local images, `![[image.png]]` embeds), structured frontmatter editor, backlinks, related notes with 1-click *Insert [[link]]*. Auto-save (1.5 s by default; with it off Cortex asks before you leave unsaved changes), *Rename* with optional `[[link]]` updates across all watched folders, *Move to Recycle Bin*, `[[Note#Heading]]` links that scroll to the heading, and tag chips that list every note with that tag. |
| Graph | Force-directed canvas graph: solid edges for links, dashed for semantic similarity; folder/tag filters, similarity slider, orphan highlighting, node search, click to preview/open. |
| Desktop | System tray (Open, Quick Search/Capture, Pause/Resume, Quit), global spotlight `Ctrl+Shift+Space`, `Ctrl/Cmd+K` command palette, drag-and-drop import, Reveal in Explorer, Open with default app, light/dark theme following the OS. |
| Quality | Health dashboard (queue, failures with Retry, metrics, provider tests, Ollama detection, rebuild) and an Evaluation Lab (Recall@5/10, MRR, NDCG@10 for lexical vs vector vs hybrid). |

## Quick start (users)

1. Run `Cortex-Setup-1.0.0.exe` (installer) or `Cortex-Portable-1.0.0.exe` (no install).
2. On first launch click **Load Sample Vault**. It is copied to `%APPDATA%\Cortex\sample-vault` and
   indexed in a few seconds with the built-in offline models.
3. Try `Ctrl+K`, the Chat tab, and the Graph tab. Press `Ctrl+Shift+Space` from anywhere for the spotlight.
4. Add your own folders under **Settings → Watched folders**.

### Models

| Provider | Embeddings | Chat | Notes |
|---|---|---|---|
| Built-in demo (default) | Hashed words/stems/trigrams, 512-d | Extractive answers with citations | Offline and deterministic; good for trying Cortex, not real semantics. |
| [Ollama](https://ollama.com) | e.g. `nomic-embed-text` | e.g. `qwen2.5:7b`, `llama3.2` | Local and free. *Detect* lists installed models. |
| OpenAI-compatible | e.g. `text-embedding-3-small` | e.g. `gpt-4o-mini` | OpenAI, OpenRouter, Gemini (OpenAI-compat endpoint), Groq, LM Studio. API keys are encrypted with the OS keychain (`safeStorage`) and never shown again. |

Changing the embedding model or chunking settings re-embeds every document automatically.

### Where data lives

Everything Cortex creates is under the app data folder (`%APPDATA%\Cortex` on Windows,
`~/Library/Application Support/Cortex` on macOS, `~/.config/Cortex` on Linux):
`cortex.db` (SQLite: documents, chunks, FTS index, vectors, jobs, chats, settings), `logs/cortex.log`
(secrets redacted), `Inbox/` (quick captures, clips, imported files), and `sample-vault/`.
Watched folders are only written to when you save, create, or clip a note.

## Development

Requirements: Node.js ≥ 22.13 (for `node:sqlite` in tests and the eval CLI) and npm.

```bash
npm install
npm run dev          # electron-vite dev with hot reload
npm run verify       # tsc --noEmit (3 projects) + eslint --max-warnings 0 + vitest
npm test             # 270+ unit, property, integration, and component tests
npm run test:e2e     # builds, then runs the Playwright Electron end-to-end test
npm run eval         # retrieval benchmark on sample_vault (see below)
```

| Script | Purpose |
|---|---|
| `npm run build` | Production bundles in `out/` (main ESM, worker, CJS sandboxed preload, renderer with strict CSP). |
| `npm run dist:win` | Windows NSIS installer + portable `.exe` in `dist/`. Works on Windows, and on Linux/macOS without Wine (see `scripts/nsis-wine-shim`). |
| `npm run dist:linux` / `dist:mac` | Linux `dir` + AppImage / macOS dmg. |
| `npm run generate:pdf` | Regenerates the sample PDF (pure TS PDF writer). |
| `npm run generate:icons` | Regenerates `resources/icon.png`, `tray.png`, `icon.ico`. |

### Evaluation CLI

```bash
npm run eval                                            # mock embeddings, bundled dataset
npm run eval -- --provider ollama --model nomic-embed-text
OPENAI_API_KEY=sk-... npm run eval -- --provider openai --model text-embedding-3-small
npm run eval -- --vault ~/Notes --dataset ~/Notes/eval.jsonl --json
```

Dataset format (JSONL, paths relative to the vault):

```json
{"query": "Ebbinghaus memory decay over time", "expectedDocs": ["notes/Forgetting Curve.md"]}
```

Result on the bundled vault with the demo embedder:

```
Mode      Recall@5  Recall@10      MRR  NDCG@10
lexical    100.0%    100.0%   100.0%    99.5%
vector      96.5%     98.2%    96.5%    96.3%
hybrid     100.0%    100.0%    97.4%    97.9%
```

The bundled queries share vocabulary with the notes, so lexical search is already strong; use your
own dataset and a real embedding model to measure semantic gains.

### End-to-end tests in containers

The Playwright test launches the real Electron app with an isolated profile (`CORTEX_USER_DATA`).
On Linux CI without a setuid Chromium sandbox, run it under Xvfb as a non-root user and pass
`CORTEX_E2E_ARGS="--no-sandbox"`. To test a packaged build instead of `out/`, set
`CORTEX_E2E_EXECUTABLE=dist/linux-unpacked/cortex`.

## Security

- Renderer windows: `contextIsolation`, `sandbox`, no `nodeIntegration`, strict CSP, no navigation,
  no popups, all permission requests denied.
- One typed bridge, `window.cortexApi`; every request is validated with Zod in preload and again in
  main, and only Cortex's own pages may call it.
- Every file operation is canonicalized (`realpath`) and must stay inside an approved folder
  (symlink escapes and `..` traversal are rejected; case-insensitive on Windows).
- The web clipper resolves DNS itself, rejects loopback/private/link-local/CGNAT/reserved and
  IPv4-mapped addresses, pins the connection to the validated IP, re-checks each redirect, and caps
  size and time.
- API keys: `safeStorage` encryption, masked in the UI, redacted in logs; no plaintext fallback.
- Frontmatter is parsed as YAML only (executable `---js` frontmatter is refused).
- Local images in notes are served by a dedicated `cortex-asset://` protocol: image types only,
  resolved relative to the note, canonicalized and checked against the approved folders. The CSP
  allows that one scheme for images; `file:` stays blocked.

See [ARCHITECTURE.md](ARCHITECTURE.md) for the design and `.kiro/specs/cortex/` for the
requirements, design, and task plan.
