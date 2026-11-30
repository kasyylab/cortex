# Cortex — Implementation Tasks

Tasks are dependency-ordered. A slice is done only when `npm run typecheck`, `npm run lint`, and
`npm test` pass. Requirement IDs refer to `requirements.md`.

## Slice 1 — Scaffold, persistence, IPC bridge, domain types, mock providers

- [x] 1.1 Verify `node:sqlite` + FTS5 + `remove_diacritics` inside Electron 45 (`ELECTRON_RUN_AS_NODE`) — R1.2
- [ ] 1.2 Project scaffold: `package.json` (`type: module`), electron-vite config (main ESM, preload CJS, worker entry), tsconfigs (node, web), ESLint flat config with layer rules, Vitest projects (node + jsdom), Tailwind 4 — R1.1, R11.1
- [ ] 1.3 Domain types and text utilities (`normalizeKey`, `foldDiacritics`, tokenization) — R4.1
- [ ] 1.4 SQLite adapter: connection with PRAGMAs, migration runner, schema v1 — R1.2, design §3
- [ ] 1.5 Ports: `Embedder`, `LlmClient`, `DocumentParser`, `SecretStore`, `FileWatcher`, `IngestProcessor`, `Logger`
- [ ] 1.6 Mock embedder + mock LLM (deterministic) — R9.3
- [ ] 1.7 IPC contract with Zod schemas, result envelope, preload bridge, main router with sender check — R2.2
- [ ] 1.8 Tests: migrations, FTS diacritics, mock embedder determinism/normalization, IPC schema validation

## Slice 2 — Parsers, chunkers, web clipper

- [ ] 2.1 Wikilink, Markdown link, and tag extraction ignoring code — R3.4
- [ ] 2.2 Markdown chunker (headings, breadcrumbs, fenced blocks, paragraph splitting) — R3.7
- [ ] 2.3 Code/text chunker (lines, overlap) and PDF page chunker — R3.7
- [ ] 2.4 Deterministic chunk IDs — R3.7
- [ ] 2.5 Parsers: markdown (gray-matter with JS engine disabled), pdfjs-dist, mammoth→turndown, text/code; parser registry by extension — R3.4, R2.6
- [ ] 2.6 IP classifier + safe fetch (DNS pinning, redirect revalidation, limits) + clipper (Readability, linkedom, turndown) — R2.4, R3.5
- [ ] 2.7 Sample PDF generator script (multi-page, real text) + corrupted fixture
- [ ] 2.8 Tests: fast-check chunker invariants; frontmatter, wikilink, Unicode edge cases; corrupted/encrypted PDF; DOCX; SSRF validator; clipper against local server

## Slice 3 — Job queue, worker pool, watcher, incremental sync

- [ ] 3.1 Repositories: documents, chunks (+FTS rows), tags, aliases, links, jobs — design §3
- [ ] 3.2 Ingest pipeline (read → hash → skip/parse → chunk → embed → doc embedding) — R3.6
- [ ] 3.3 Index writer (transactional replace/remove + vector index updates) — R3.6
- [ ] 3.4 Persistent job queue: concurrency, per-path serialization, dedupe, exponential backoff, pause/resume, crash recovery, progress events — R3.9
- [ ] 3.5 Worker thread pool + worker entry; inline processor for tests — R3.8
- [ ] 3.6 Reconciler (startup/root add) + chokidar watcher adapter — R3.2, R3.3
- [ ] 3.7 Path guard (realpath + containment, Windows case-insensitivity) — R2.3
- [ ] 3.8 Tests: pipeline idempotency, modify/delete pruning, queue backoff + recovery, concurrency stress, watcher events, path traversal

## Slice 4 — Hybrid search, eval lab, sample vault

- [ ] 4.1 FTS query builder (phrases, OR, NOT, prefix, sanitization) — R4.1
- [ ] 4.2 Vector index (contiguous matrix, top-k, filtering) + cosine utilities — R4.2
- [ ] 4.3 RRF fusion with score breakdown — R4.3
- [ ] 4.4 Search service with filters (type, root, tags, dates, frontmatter, doc IDs) and snippets — R4.4
- [ ] 4.5 Eval metrics (Recall@k, MRR, NDCG@10) + eval service + `npm run eval` CLI — R7.4
- [ ] 4.6 `sample_vault` (15+ notes, code, generated PDF, `eval/retrieval.jsonl`) — R10.2
- [ ] 4.7 Tests: RRF/cosine properties, query builder, search filters, Romanian diacritics, eval on sample vault

## Slice 5 — Grounded RAG chat

- [ ] 5.1 Ollama + OpenAI-compatible embedders and LLM clients (streaming, abort) — R9.1, R9.2
- [ ] 5.2 Prompt builder, citation extraction/validation, query rewrite — R5.3, R5.4, R5.6
- [ ] 5.3 Chat service: conversations, scope, streaming, stop, persistence, trace — R5.1–R5.6
- [ ] 5.4 Settings service with `safeStorage`-backed secrets and masking; provider factory; embedding signature change ⇒ rebuild — R2.5, R9.4
- [ ] 5.5 Tests: provider adapters against local HTTP servers, chat end-to-end with citations, strict mode, stop, secrets masking

## Slice 6 — Graph, backlinks, related notes

- [ ] 6.1 Backlinks by link key + aliases — R6.2
- [ ] 6.2 Document embeddings + related notes excluding linked docs — R6.3
- [ ] 6.3 Graph builder (explicit + semantic edges, orphans, filters, threshold) — R6.4
- [ ] 6.4 Tests: graph builder unit tests, backlinks/related integration

## Slice 7 — Desktop UI

- [ ] 7.1 App shell, routing, theme (system/light/dark), sidebar, toasts, error boundary — R8.3
- [ ] 7.2 Onboarding + Load Sample Vault — R10.1
- [ ] 7.3 Search view with filters and score breakdown — R4
- [ ] 7.4 Notes view: CodeMirror editor, `[[`/`#` autocomplete, preview (GFM, KaTeX, highlight, Mermaid, wikilinks), frontmatter editor, backlinks, related notes, save, reveal/open, PDF/text viewers — R6.1–R6.3
- [ ] 7.5 Chat view: conversations, scope picker, streaming, stop, citations, retrieval trace, Source Inspector — R5
- [ ] 7.6 Graph view (canvas + d3-force) — R6.4
- [ ] 7.7 Health dashboard — R7.3
- [ ] 7.8 Eval Lab — R7.4
- [ ] 7.9 Settings (providers, keys, Ollama detection, tests, chunking, RRF, shortcut, theme, roots) — R9
- [ ] 7.10 Command palette — R7.1
- [ ] 7.11 Drag-and-drop import — R8.2
- [ ] 7.12 Component tests: command palette, citation inspector, editor autocomplete, settings

## Slice 8 — Desktop integration, E2E, docs, packaging

- [ ] 8.1 Tray, close-to-tray, single-instance — R8.1, R8.4
- [ ] 8.2 Global spotlight window + configurable shortcut — R7.2
- [ ] 8.3 Native dialogs, reveal, open with default app — R8.2
- [ ] 8.4 Playwright Electron E2E (sample vault → search → note → chat → citation → graph) — R11.6
- [ ] 8.5 README.md + ARCHITECTURE.md
- [ ] 8.6 electron-builder config (NSIS + portable + linux dir), icons, build verification — R1.3
