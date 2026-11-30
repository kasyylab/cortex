# Cortex — Requirements

Cortex is a local-first desktop "second brain": it indexes the user's local documents, offers hybrid
(lexical + semantic) search, grounded RAG chat with verifiable citations, a Markdown editor with
backlinks, and an interactive knowledge graph. It ships as a standalone Electron app (`.exe` NSIS
installer and portable `.exe`) with zero external runtime dependencies.

Requirements use EARS phrasing ("WHEN … THE SYSTEM SHALL …"). Each has an ID referenced from
`design.md` and `tasks.md`.

## 0. Glossary

| Term | Meaning |
|---|---|
| Root | A user-approved folder that Cortex watches and indexes (watched folder, Inbox, or Sample Vault). |
| Document | One indexed file inside a root. |
| Chunk | A contiguous, retrievable slice of a document with provenance (heading path, page, lines). |
| Provider | Embedding or LLM backend: `mock`, `ollama`, `openai` (OpenAI-compatible). |
| RRF | Reciprocal Rank Fusion: `score = Σ wᵢ / (k + rankᵢ)`. |
| Strict grounding | Chat mode where answers may only use retrieved context. |

## 1. Platform & packaging

- **R1.1** THE SYSTEM SHALL be built with Electron (latest stable at build time: 45.x), electron-vite,
  TypeScript `strict: true` in main, preload, and renderer, React, Vite, and Tailwind CSS.
- **R1.2** THE SYSTEM SHALL NOT depend on native addons that require `node-gyp` or a C/C++ toolchain.
  Storage SHALL use the runtime's built-in `node:sqlite` (verified with FTS5 in Electron 45 / Node 24.22).
- **R1.3** THE SYSTEM SHALL be packaged with electron-builder into a Windows NSIS installer and a
  portable `.exe`; Linux/macOS targets SHALL be configured as well.
- **R1.4** THE SYSTEM SHALL store its database, config, logs, Inbox, and sample vault copy in
  `app.getPath('userData')` (`%APPDATA%/Cortex` on Windows) and SHALL NOT write metadata into watched folders.
- **R1.5** THE SYSTEM SHALL work fully offline in demo mode using the deterministic mock providers.

## 2. Security

- **R2.1** Renderer windows SHALL use `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`,
  `webSecurity: true`, a strict Content-Security-Policy, denied permission requests, blocked navigation,
  and blocked `window.open` (external http(s) links open in the OS browser).
- **R2.2** The preload SHALL expose a single typed bridge `window.cortexApi`. Every IPC request payload
  SHALL be validated with Zod in the main process (and pre-validated in preload); invalid payloads are
  rejected with a typed error. IPC senders SHALL be verified to be Cortex's own frames.
- **R2.3** WHEN any file is read, written, revealed, or opened THE SYSTEM SHALL canonicalize the path
  (`realpath`) and verify it is inside an approved root; otherwise it SHALL reject the operation
  (`PATH_OUTSIDE_ROOT`). Comparisons SHALL be case-insensitive on Windows.
- **R2.4** WHEN clipping a URL THE SYSTEM SHALL allow only `http`/`https`, resolve DNS, reject loopback,
  private (RFC1918), CGNAT, link-local, unique-local, multicast, reserved, unspecified, and IPv4-mapped
  private addresses, pin the connection to the validated IP (anti DNS-rebinding), re-validate every
  redirect hop (max 5), and cap response size (5 MB) and time (15 s).
- **R2.5** Provider API keys SHALL be encrypted with Electron `safeStorage`, never returned to the renderer
  (only `hasApiKey` + masked form), and redacted from logs.
- **R2.6** YAML frontmatter parsing SHALL disable executable front-matter engines (e.g. `---js`).

## 3. Ingestion

- **R3.1** Users SHALL add/remove watched folders through the native folder picker. Removing a root
  SHALL remove its documents, chunks, vectors, links, and pending jobs.
- **R3.2** THE SYSTEM SHALL watch roots in real time (chokidar, debounced, write-finish aware) and
  handle additions, edits, renames (unlink + add), deletions, and directory deletions.
- **R3.3** On startup and on root add THE SYSTEM SHALL reconcile disk vs. index: enqueue new/changed
  files (size/mtime pre-check, SHA-256 confirmation) and prune documents whose files no longer exist.
- **R3.4** Supported formats, all parsed in pure JS/TS:
  - Markdown `.md/.markdown`: YAML frontmatter (gray-matter), `#tags` (inline and frontmatter `tags`),
    `[[wikilinks]]` incl. `[[Note|Alias]]`, `[[Note#Heading]]`, `[[Note#Heading|Alias]]`, and standard
    Markdown links to local `.md` files; links/tags inside code SHALL be ignored.
  - PDF via `pdfjs-dist` with page-by-page text and exact page numbers; encrypted, corrupted, or
    image-only PDFs SHALL fail that job with a clear reason without stopping the queue.
  - DOCX via `mammoth` (headings preserved, converted to Markdown).
  - Plain text and source code: `.txt .ts .tsx .js .jsx .mjs .cjs .py .rs .go .java .c .h .cpp .cs .rb
    .php .sh .sql .json .yaml .yml .toml .css .html .xml`.
- **R3.5** Web clipper: given a URL THE SYSTEM SHALL fetch it safely (R2.4), extract the article with
  `@mozilla/readability` + `linkedom`, convert it to Markdown with `turndown`, add frontmatter
  (`title`, `source`, `captured`, `tags: [clipping]`), save it into the Inbox, and index it.
- **R3.6** THE SYSTEM SHALL skip unchanged files (same SHA-256), re-chunk/re-embed only modified
  files, and prune chunks, vectors, tags, and links of deleted files.
- **R3.7** Chunking:
  - Markdown chunks SHALL follow heading boundaries, SHALL never split a fenced code block, SHALL carry
    the breadcrumb `Title > H1 > H2 > H3`, and SHALL be split on paragraph boundaries when a section
    exceeds the configured size.
  - PDF chunks SHALL carry exact `pageStart`/`pageEnd`.
  - Code chunks SHALL be line-based with configurable size and overlap and carry line ranges.
  - All chunk IDs SHALL be deterministic (same input ⇒ same IDs).
- **R3.8** Parsing, chunking, and embedding SHALL run in a Node worker thread pool so the UI never blocks.
- **R3.9** The job queue SHALL be persisted (`pending`, `running`, `completed`, `failed`), have bounded
  concurrency, exponential backoff retries, pause/resume, per-path serialization and de-duplication,
  recovery of interrupted `running` jobs on restart, and push live progress to the UI.

## 4. Hybrid search

- **R4.1** Lexical search SHALL use SQLite FTS5 BM25 with column weights (title, heading, body),
  support quoted phrases, `AND`, `OR`, `-term`/`NOT term`, BM25-ranked OR of bare words, prefix search, diacritic-insensitive
  matching (Romanian `ăâîșț`, incl. comma-below `ș ț`), and highlighted snippets. User input SHALL be
  sanitized so it can never produce an FTS5 syntax error.
- **R4.2** Vector search SHALL use cosine similarity over L2-normalized `Float32Array` embeddings
  persisted as BLOBs and held in a contiguous in-memory matrix.
- **R4.3** Hybrid search SHALL fuse rankings with weighted RRF (configurable `k`, lexical and vector
  weights) and return `lexicalRank`, `vectorRank`, `lexicalScore`, `vectorScore`, `rrfScore` per result.
- **R4.4** Filters: file type, root, tags (all-of), modified date range, frontmatter field equality,
  and explicit document IDs.
- **R4.5** Hybrid search over the bundled sample vault SHALL return results in < 200 ms.

## 5. Grounded RAG chat

- **R5.1** Responses SHALL stream token-by-token over IPC; the user SHALL be able to stop generation;
  partial output SHALL be persisted with status `stopped`.
- **R5.2** Conversations and messages (incl. citations and trace) SHALL be persisted; multi-turn
  history SHALL be sent to the LLM.
- **R5.3** Strict grounding (default on): the model SHALL answer only from retrieved context; WHEN no
  context is retrieved THE SYSTEM SHALL reply that the knowledge base lacks sufficient evidence without
  calling the LLM.
- **R5.4** Answers SHALL contain inline citations `[n]` that map to retrieved chunks; out-of-range
  citations SHALL be removed and reported in the trace. Clicking a citation SHALL open the Source
  Inspector at the exact chunk (highlighted), heading, line range, or PDF page.
- **R5.5** A conversation SHALL be scopable to all, specific roots, specific tags, or pinned documents.
- **R5.6** Each assistant message SHALL expose a collapsible retrieval trace: original question,
  rewritten query (context-aware rewrite when history exists), retrieved chunks and score breakdowns,
  provider/model, and timings.

## 6. Editor, backlinks, graph

- **R6.1** Split Markdown editor (CodeMirror 6) with live preview supporting GFM, syntax-highlighted
  code, KaTeX math, Mermaid diagrams, clickable `[[wikilinks]]`; `[[` autocomplete of note titles and
  aliases; `#` tag autocomplete; a structured YAML frontmatter editor. Saving writes to disk (atomic
  write inside the root) and triggers incremental re-indexing.
- **R6.2** Backlinks panel listing documents that link to the current note (by title or alias).
- **R6.3** Related Notes computed from document-level embeddings, excluding already-linked notes, with
  1-click "Insert [[link]]".
- **R6.4** Interactive force-directed graph (canvas) distinguishing explicit link edges (solid) from
  semantic edges (dashed); filter by root and tag, similarity-threshold slider, orphan highlighting,
  node search, click to preview and open.

## 7. Command palette, spotlight, health, eval

- **R7.1** Command palette (`Ctrl/Cmd+K`): hybrid search, jump to note, create quick note, clip URL,
  ask AI, navigate views.
- **R7.2** Global spotlight (`Ctrl+Shift+Space`, configurable): an always-on-top overlay window for
  quick search, quick capture (to Inbox), clip URL, and ask AI, available while the main window is hidden.
- **R7.3** Health dashboard: live queue counts and running jobs, failed jobs table with exact errors
  and Retry / Retry all, index metrics (documents, chunks, vectors, DB size, embedding signature),
  provider connection tests, Ollama detection, pause/resume, and full rebuild.
- **R7.4** Evaluation Lab (UI and `npm run eval`) running a JSONL dataset (`{"query", "expectedDocs"}`)
  and computing Recall@5, Recall@10, MRR, NDCG@10 for lexical, vector, and hybrid modes.

## 8. Desktop integration

- **R8.1** System tray with *Open Cortex*, *Quick Search / Capture*, *Pause/Resume Indexing*, *Quit*.
  Closing the main window hides it to the tray (configurable); watchers keep running.
- **R8.2** Native dialogs for folder/file selection; drag-and-drop of files from the OS (files inside a
  root are opened, files outside are copied into the Inbox and indexed); *Reveal in Explorer*
  (`shell.showItemInFolder`) and *Open with Default App* (`shell.openPath`).
- **R8.3** Theme follows the OS (`nativeTheme`) with manual override (system/light/dark).
- **R8.4** Single instance lock; a second launch focuses the existing window.

## 9. Providers

- **R9.1** Ollama: configurable base URL, embedding and chat model, auto-detection of the running
  server and installed models, streaming chat.
- **R9.2** OpenAI-compatible: base URL, API key, models; works with OpenAI, OpenRouter, Gemini
  OpenAI-compat, Groq, LM Studio; streaming SSE chat.
- **R9.3** Mock: deterministic hashed word / stem / character-trigram embeddings (512-d) and a
  deterministic extractive LLM that cites sources; default on first run.
- **R9.4** WHEN the embedding signature (provider, model, dimensions) changes THE SYSTEM SHALL clear
  vectors and re-embed all documents.

## 10. Onboarding & sample vault

- **R10.1** First launch SHALL show onboarding with 1-click *Load Sample Vault*.
- **R10.2** The bundled `sample_vault` SHALL contain ~15 interconnected Markdown notes (incl. Romanian
  diacritics), code snippets, a real generated PDF, and an eval JSONL dataset. Loading copies it into
  `userData/sample-vault` and registers it as a root.

## 11a. Hardening & daily-driver polish

- **R12.1** WHEN the main window is closed and close-to-tray is off (or no tray icon exists) THE SYSTEM
  SHALL quit, even though the hidden spotlight window exists.
- **R12.2** WHEN the main window is (re)created to show a route THE SYSTEM SHALL load that route
  directly, and SHALL deliver later `nav.navigate` events only after the page has loaded.
- **R12.3** The ingest worker pool size SHALL follow `queue.concurrency` without a restart.
- **R12.4** The Source Inspector SHALL show the full `pageStart..pageEnd` text for PDF chunks, placed by
  offset; if the passage cannot be located it SHALL fall back to the source text without duplicating it.
- **R12.5** Tag chips SHALL open `/search?tag=<tag>` with the Tag filter set, listing notes with that
  tag whether it is inline or frontmatter-only.
- **R12.6** `[[Note#Heading]]` links SHALL scroll the editor and preview to the heading.
- **R12.7** Notes SHALL be movable to the OS Recycle Bin and renameable in place (atomic rename, same
  extension), optionally rewriting `[[wikilinks]]` to the old file name across watched folders; ambiguous
  names (several files share it) SHALL NOT be rewritten.
- **R12.8** Notes SHALL auto-save after a configurable idle delay (default on, 1.5 s); with auto-save off,
  leaving a note with unsaved changes SHALL ask Save / Discard / Cancel.
- **R12.9** Document embeddings SHALL be held in an in-memory index maintained incrementally.
- **R12.10** Chat retrieval SHALL cap chunks per document (default 2, configurable, filling remaining
  slots only when other documents run out); answers SHALL offer Copy Markdown, Regenerate (latest
  answer), and Save as Note with citations converted to `[[wikilinks]]`.
- **R12.11** Relative local images SHALL render in the preview through a PathGuard-protected
  `cortex-asset://` protocol; `file:` SHALL remain blocked by the CSP.

## 11. Quality gates

- **R11.1** `tsc --noEmit` on every tsconfig, `eslint` with `--max-warnings 0`, and `vitest run` SHALL pass
  with zero errors after every slice. No stubs, `TODO`s, mocked UI handlers, or skipped tests in the product.
- **R11.2** Property-based tests (fast-check): chunkers (no empty chunks, monotonic positions, fenced
  blocks intact, deterministic IDs, full coverage), RRF (monotonicity, symmetry, ties, bounds), cosine.
- **R11.3** Edge-case tests: frontmatter, wikilinks with alias/heading, corrupted PDF, Unicode and
  Romanian diacritics, path traversal, SSRF validator.
- **R11.4** Integration tests: full pipeline ingest → hybrid search → grounded chat with citation
  validation; parallel ingestion + concurrent search stress; crash recovery of `running` jobs.
- **R11.5** Component tests (Testing Library): command palette, citation inspector, Markdown editor
  wikilink autocomplete, settings screen.
- **R11.6** Playwright Electron E2E: load sample vault → hybrid search → open note → ask RAG question
  → click citation → open knowledge graph.
