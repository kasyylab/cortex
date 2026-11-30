# Cortex architecture

The full specification lives in `.kiro/specs/cortex/` (`requirements.md`, `design.md`, `tasks.md`).
This document is the map of the code.

## Processes

```mermaid
flowchart LR
  subgraph Renderer["Renderer windows (sandboxed React)"]
    Main[Main window]
    Spot[Spotlight window]
  end
  Preload["preload/index.cjs<br/>window.cortexApi + Zod"]
  subgraph MainProc["Electron main process"]
    Router["IPC dispatcher<br/>sender check + Zod"]
    Cortex["application/Cortex<br/>(composition root)"]
    SQLite[("node:sqlite<br/>WAL + FTS5")]
    Vec["VectorIndex<br/>Float32Array"]
    Queue["JobQueue<br/>(persistent)"]
    Watch["chokidar"]
    OS["tray · globalShortcut ·<br/>dialog · shell · safeStorage"]
  end
  Pool["worker_threads pool<br/>parse → chunk → embed"]
  Prov[("Ollama / OpenAI-compatible / mock")]
  Main & Spot --> Preload --> Router --> Cortex
  Cortex --> SQLite & Vec
  Watch --> Queue --> Pool --> Queue
  Cortex -- events --> Preload
  Pool & Cortex --> Prov
```

- **Single writer.** Only the main thread writes SQLite (one transaction per document), so there are
  no lock conflicts. Workers do the CPU-heavy work and return plain data (`IngestResult`).
- **Vectors** are stored as `Float32Array` BLOBs next to their chunks and loaded into one contiguous
  matrix at startup; search is a brute-force dot product over unit vectors with a top-k heap.
  Document-level vectors get their own in-memory index (`Cortex.docVectors`), updated by the
  IndexWriter on every index/remove, so related notes and the graph never re-read embeddings.
- **Worker pool size** follows `settings.queue.concurrency` live: it grows on demand and terminates
  idle workers above the limit.
- **Window lifecycle** decisions (close-to-tray vs quit, delivering a route to a page that is still
  loading) live in `src/main/windowLifecycle.ts`, free of Electron imports so they are unit tested.
- **Local images**: `cortex-asset://doc/<docId>/<base64url(ref)>` → `serveAsset()` →
  `DocumentsService.resolveAsset()` (image extensions only, relative to the note or its root,
  PathGuard-checked). Base64url keeps `.`/`..` from being treated as path segments by the URL parser.
- **Packaging**: the same `app.asar` runs on every OS; the worker is a separate ESM chunk
  (`out/main/chunks/ingestWorker-*.js`) loaded from inside the asar.

## Source layout

```
src/
  domain/        Pure TypeScript (no Node/Electron): chunkers, wikilink/tag parsing, FTS query
                 builder, RRF, vector math + VectorIndex, graph builder, eval metrics, IP classifier,
                 RAG prompt/citation logic, deterministic hash embedding.
  ports/         Interfaces: Embedder, LlmClient, DocumentParser, SecretStore, FileWatcher,
                 IngestProcessor, Logger.
  adapters/      sqlite/ (Database, migrations, Store, JobsRepo, ChatRepo), parsers/ (markdown,
                 pdfjs-dist, mammoth, text/code), providers/ (mock, ollama, openai), web/ (safeFetch,
                 clipper), watcher/ (chokidar), workers/ (pool), fs/ (scanner, atomic write).
  application/   Use cases: Cortex composition root, ingest pipeline + IndexWriter + JobQueue,
                 RootsService (reconcile/watch), SearchService, ChatService, GraphService,
                 DocumentsService, EvalService, SettingsService, PathGuard, logger.
  shared/        Zod schemas and the IPC contract shared by main, preload, and renderer.
  main/          Electron lifecycle, windows, IPC handlers, tray, shortcut, safeStorage, worker entry.
  preload/       contextBridge bridge (bundled CJS for the sandbox).
  renderer/      React UI: views (Search, Notes, Chat, Graph, Health, Eval, Settings, Onboarding,
                 Spotlight) and components (palette, editor, preview, inspector, trace).
```

ESLint enforces the dependency direction (`domain` imports nothing outside itself; `ports` only
`domain`; `application`/`adapters` never import Electron; the renderer only `shared` and `domain`).

## Key flows

**Ingestion.** `chokidar` events and startup reconciliation (size/mtime scan) enqueue `index` or
`remove` jobs (one pending job per path). The queue claims due jobs up to the configured concurrency,
never two for the same path, and sends them to the worker pool: read → SHA-256 (unchanged ⇒ skip) →
parse → structure-aware chunking → batch embedding → document vector. The `IndexWriter` replaces the
document's rows, FTS rows, tags, aliases, and links in one transaction and updates the in-memory
vector index. Failures retry with capped exponential backoff; parse errors that cannot succeed
(encrypted/image-only PDF, unsupported type) fail immediately. On startup, jobs left `running` by a
crash go back to `pending`.

**Search.** User text → safe FTS5 expression (every term quoted; OR-ranked by BM25; `AND`,
phrases, `-exclude`, prefix) → BM25 with column weights (title 8, heading 4, body 1) and snippets;
in parallel the query is embedded and scored against the vector index (pre-filtered by the same SQL
filters). Ranks are fused with weighted RRF (`k = 60` by default).

**Chat.** Optional context-aware query rewrite (only with history) → scoped hybrid retrieval (top 6)
→ numbered context prompt (strict or permissive system prompt) → streamed tokens over IPC →
citation validation (out-of-range `[n]` removed and reported) → persisted message with citations
and trace. With strict grounding and no retrieved context the LLM is not called at all.

**Links.** Markdown notes are addressed by file name without extension, other files by full name;
frontmatter `aliases` and a differing `title` also resolve. Links are stored by normalized key
(case-, whitespace-, and diacritic-insensitive) and resolved at query time, so creating a note
instantly fixes dangling links to it.

## Tests

| Suite | Location | Highlights |
|---|---|---|
| Domain | `tests/domain` | fast-check properties for chunkers (coverage, monotonic, fences intact, determinism), RRF, cosine/top-k/VectorIndex, FTS5 query safety against a real FTS5 table, IP classifier, metrics, graph. |
| Adapters | `tests/adapters` | SQLite migrations/WAL/FTS diacritics, parsers with generated PDFs (incl. encrypted, image-only, corrupted) and DOCX, SSRF guard and clipper against a local server, Ollama/OpenAI adapters against fake HTTP servers. |
| Application | `tests/application` | Pipeline idempotency and pruning, job queue (backoff, max attempts, pause, per-path serialization, crash recovery), worker pool (real worker threads, crash replacement), watcher, 300-file parallel ingestion with concurrent searches and a second connection, search filters, chat end-to-end with citation verification, graph/backlinks, documents (save, import, clip), settings secrets. |
| Renderer | `tests/renderer` | Command palette, Source Inspector, Markdown editor `[[` autocomplete, frontmatter editor, Settings screen, against a fake `cortexApi` that validates every call with the real contract. |
| E2E | `e2e/` | Launches the built (or packaged) Electron app: security posture, sample vault, hybrid search, note, chat, citation inspector, graph, palette. |
