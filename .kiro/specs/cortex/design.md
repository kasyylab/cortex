# Cortex — Design

## 1. Key decisions

| Decision | Choice | Why |
|---|---|---|
| Storage + lexical index | `node:sqlite` (`DatabaseSync`) with WAL + FTS5 `unicode61 remove_diacritics 2` | Verified in Slice 1: Electron 45.5.0 ships Node 24.22.3 with SQLite 3.54.1 and FTS5; `'stiinta'` matches `'Știință'`. No WASM, no native addon. |
| Vector store | Embeddings stored as `Float32Array` BLOBs in SQLite; contiguous in-memory matrix for brute-force cosine | Persistence and transactional consistency with chunks for free; brute force over ≤ 100k chunks × 768-d is a few ms. |
| Concurrency | Main process is the single DB writer; a `worker_threads` pool does read + parse + chunk + embed | One writer ⇒ no `SQLITE_BUSY`; heavy CPU never blocks the UI thread. |
| IPC | One contract file (`src/shared/ipc/contract.ts`) with Zod request/response schemas; preload generated from it | One source of truth; validated at the trust boundary. |
| Module format | `"type": "module"`; main + worker ESM; preload CJS (`index.cjs`) | Sandboxed preloads must be CommonJS; `pdfjs-dist` is ESM-only. |
| Imports | Relative imports only | Works unchanged in electron-vite, vitest, and tsx. |
| Secrets | Async `SecretStore` port over Electron's async `safeStorage`; decrypted keys cached in memory only | The sync safeStorage API is deprecated in Electron 45 and removed in 46. |
| Windows cross-build | `scripts/nsis-wine-shim` exposes electron-builder's pure-JS `UninstallerReader` through the Wine toolset hook | Produces the NSIS installer on Linux/macOS without installing Wine. |

## 2. Architecture

```mermaid
flowchart LR
  subgraph Renderer["Renderer (sandboxed, React)"]
    UI[Views: Search, Notes, Chat, Graph, Health, Eval, Settings]
    SP[Spotlight window]
  end
  subgraph Preload
    BR["window.cortexApi (Zod pre-validation)"]
  end
  subgraph Main["Electron main process"]
    IPC[IPC router + Zod validation + sender check]
    APP[Application services]
    DB[(node:sqlite WAL + FTS5)]
    VI[VectorIndex Float32Array]
    Q[Persistent JobQueue]
    W[chokidar watcher]
    TRAY[Tray / globalShortcut / dialogs / shell]
  end
  subgraph Workers["worker_threads pool"]
    P[parse → chunk → embed]
  end
  UI --> BR --> IPC --> APP
  SP --> BR
  APP --> DB
  APP --> VI
  W --> Q --> P --> Q
  Q --> APP
  APP -->|events| BR --> UI
  APP -->|HTTP| PROV[(Ollama / OpenAI-compatible / Mock)]
  P -->|HTTP| PROV
```

### 2.1 Layers (`src/`)

| Layer | Contents | May import |
|---|---|---|
| `domain/` | Chunkers, wikilink/tag parser, text normalization, FTS query builder, RRF, cosine/top-k, graph builder, eval metrics, IP classifier. Pure TS, no Node or Electron APIs. | nothing outside `domain` |
| `ports/` | Interfaces: `Embedder`, `LlmClient`, `DocumentParser`, `SecretStore`, `FileWatcher`, `IngestProcessor`, `Clock`, `Logger`. | `domain` |
| `adapters/` | SQLite repositories and migrations, Ollama/OpenAI/mock providers, parsers (markdown, pdfjs, mammoth, text/code), safe fetch + clipper, chokidar watcher, memory secret store. | `domain`, `ports`, Node, libraries |
| `application/` | Use-case services: ingestion pipeline, job queue, sync/reconcile, search, chat, graph, eval, settings, vault, path guard, composition root `createCortex()`. | `domain`, `ports`, `adapters` |
| `shared/` | IPC contract (Zod schemas + inferred types) shared by main, preload, renderer. | `zod` |
| `main/` | Electron lifecycle, windows, IPC router, tray, shortcuts, `safeStorage` secret store, worker pool, worker entry. | everything above + Electron |
| `preload/` | `contextBridge` bridge. | `shared`, Electron renderer APIs |
| `renderer/` | React UI. | `shared` (types and schemas only) |

ESLint `no-restricted-imports` enforces: `domain` imports no `node:*`, `electron`, or outer layers;
`ports` imports only `domain`; `renderer` imports nothing from `main`, `application`, `adapters`.

### 2.2 Ingestion flow

```mermaid
sequenceDiagram
  participant W as Watcher/Reconciler
  participant Q as JobQueue (SQLite)
  participant P as Worker pool
  participant S as IndexWriter (main)
  participant V as VectorIndex
  participant UI as Renderer
  W->>Q: enqueue(index|remove, path) (dedupe pending per path)
  Q->>Q: pick due jobs (concurrency N, skip paths already running)
  Q->>P: process({path, rootId, knownHash, config})
  P->>P: read → sha256 → (unchanged? return skip) → parse → chunk → embed
  P-->>Q: IngestResult
  Q->>S: write(result) in one transaction
  S->>V: upsert/remove vectors
  Q-->>UI: index:progress event
  Note over Q: failure ⇒ attempts++, next_run_at = now + base·2^attempts; attempts ≥ max ⇒ failed
```

Crash recovery: on start, `UPDATE jobs SET status='pending' WHERE status='running'`.

### 2.3 Search flow

1. `buildFtsQuery(input)` turns user text into a safe FTS5 expression: each term is double-quoted
   (embedded quotes doubled); bare words are OR-ed and ranked by BM25 (search-engine "match"
   semantics, which measured far better on natural-language queries than implicit AND: lexical
   Recall@10 28.9% → 100% on the sample benchmark); `AND` binds neighbours, phrases stay phrases,
   `-term`/`NOT term` exclude, stopwords are dropped when other terms remain, and the last bare term
   gets a prefix `*` in "as-you-type" mode. A query with only negations returns no lexical hits.
2. Lexical: `SELECT … bm25(chunks_fts, 8.0, 4.0, 1.0) … snippet(…)` joined with filter SQL; top `L`.
3. Vector: embed the query; allowed chunk set from the same filter SQL (only when filters are set);
   top `L` by dot product (vectors are normalized).
4. Fusion: `rrf = wL/(k + rankL) + wV/(k + rankV)` (missing rank ⇒ 0 contribution); ties broken by
   best individual rank, then chunk ID for determinism.

### 2.4 Chat flow

```mermaid
sequenceDiagram
  participant UI
  participant C as ChatService
  participant S as SearchService
  participant L as LlmClient
  UI->>C: chat.send(conversationId, text, strict)
  C->>C: persist user msg + assistant placeholder (status streaming)
  C-->>UI: {streamId, messageIds}
  C->>L: rewriteQuery(history, text) (only if history)
  C->>S: hybrid search (conversation scope), top 6
  alt no chunks and strict
    C-->>UI: insufficient-evidence message (no LLM call)
  else
    C->>L: stream(system prompt + numbered context + history + question, AbortSignal)
    L-->>C: tokens
    C-->>UI: chat:stream {token}
  end
  C->>C: extract [n], drop invalid, persist content + citations + trace
  C-->>UI: chat:stream {done, message}
```

## 3. Database schema (migration v1)

```sql
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL);
CREATE TABLE roots (
  id TEXT PRIMARY KEY, path TEXT NOT NULL UNIQUE, label TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('user','inbox','sample')), added_at INTEGER NOT NULL);
CREATE TABLE documents (
  id TEXT PRIMARY KEY, root_id TEXT NOT NULL REFERENCES roots(id) ON DELETE CASCADE,
  path TEXT NOT NULL UNIQUE, rel_path TEXT NOT NULL, title TEXT NOT NULL, link_key TEXT NOT NULL,
  file_type TEXT NOT NULL, ext TEXT NOT NULL, size INTEGER NOT NULL, mtime_ms INTEGER NOT NULL,
  content_hash TEXT NOT NULL, frontmatter_json TEXT NOT NULL DEFAULT '{}', page_count INTEGER,
  word_count INTEGER NOT NULL DEFAULT 0, embedding BLOB, warnings_json TEXT NOT NULL DEFAULT '[]',
  indexed_at INTEGER NOT NULL);
CREATE INDEX idx_documents_link_key ON documents(link_key);
CREATE INDEX idx_documents_root ON documents(root_id);
CREATE TABLE doc_aliases (doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  alias_key TEXT NOT NULL, PRIMARY KEY (doc_id, alias_key));
CREATE INDEX idx_doc_aliases_key ON doc_aliases(alias_key);
CREATE TABLE doc_tags (doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  tag TEXT NOT NULL, PRIMARY KEY (doc_id, tag));
CREATE INDEX idx_doc_tags_tag ON doc_tags(tag);
CREATE TABLE links (
  id INTEGER PRIMARY KEY, source_doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  target_key TEXT NOT NULL, target_raw TEXT NOT NULL, heading TEXT, alias TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('wikilink','markdown')), position INTEGER NOT NULL);
CREATE INDEX idx_links_target ON links(target_key);
CREATE INDEX idx_links_source ON links(source_doc_id);
CREATE TABLE chunks (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE,
  doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE, ordinal INTEGER NOT NULL,
  text TEXT NOT NULL, heading_path TEXT NOT NULL DEFAULT '', char_start INTEGER NOT NULL,
  char_end INTEGER NOT NULL, page_start INTEGER, page_end INTEGER, line_start INTEGER,
  line_end INTEGER, embedding BLOB);
CREATE INDEX idx_chunks_doc ON chunks(doc_id);
CREATE VIRTUAL TABLE chunks_fts USING fts5(title, heading, body,
  tokenize = 'unicode61 remove_diacritics 2');          -- rowid = chunks.seq
CREATE TABLE jobs (
  id INTEGER PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('index','remove')),
  path TEXT NOT NULL, root_id TEXT NOT NULL, force INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('pending','running','completed','failed')),
  attempts INTEGER NOT NULL DEFAULT 0, max_attempts INTEGER NOT NULL, next_run_at INTEGER NOT NULL,
  last_error TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE UNIQUE INDEX idx_jobs_pending_path ON jobs(path) WHERE status = 'pending';
CREATE INDEX idx_jobs_status ON jobs(status, next_run_at);
CREATE TABLE conversations (id TEXT PRIMARY KEY, title TEXT NOT NULL, scope_json TEXT NOT NULL,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE messages (id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('user','assistant')), content TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('complete','streaming','stopped','error')),
  citations_json TEXT NOT NULL DEFAULT '[]', trace_json TEXT, created_at INTEGER NOT NULL);
CREATE INDEX idx_messages_conv ON messages(conversation_id, created_at);
```

Notes:
- FTS rows are written/deleted explicitly in the same transaction as their chunk rows
  (`rowid = chunks.seq`); deleting a document deletes FTS rows first, then chunks/document.
- Completed jobs older than 24 h are purged at startup; at most 500 are kept.
- PRAGMAs: `journal_mode=WAL`, `synchronous=NORMAL`, `foreign_keys=ON`, `busy_timeout=5000`.
- `meta.schema_version` drives migrations; `meta.embedding_signature` = `provider:model:dims`.
- Document ID = first 24 hex chars of `sha256(canonicalPath)` (lower-cased on Windows/macOS).
- Chunk ID = 64-bit pure-TS hash (FNV-1a ‖ murmur3-style) of `docKey | ordinal | charStart | charEnd | hash(text)`,
  so the domain chunker stays free of Node APIs.
- Link key: Markdown files are addressed without extension (`[[Note]]`), other files by full name
  (`[[rrf.ts]]`); aliases and a differing title are stored in `doc_aliases`.
- Migration v2 adds `documents.extracted_text` and `documents.pages_json` (PDF page spans, DOCX
  Markdown) so the Source Inspector shows exactly the text chunk offsets refer to.

## 4. IPC contract

All channels live in `src/shared/ipc/contract.ts` as `{ request: ZodSchema, response: ZodSchema }`.
Responses are wrapped: `{ ok: true, data } | { ok: false, error: { code, message } }`, and the preload
unwraps into a resolved value or a thrown `CortexError`.

| Channel | Request | Response |
|---|---|---|
| `app.getInfo` | – | version, platform, paths, `firstRun`, `sampleLoaded` |
| `app.completeOnboarding` | – | void |
| `roots.list` / `roots.add` / `roots.remove` | – / `{path?}` / `{id}` | `Root[]` / `Root \| null` / void |
| `vault.loadSample` | – | `Root` |
| `index.status` | – | queue counts, running/failed jobs, metrics, `paused` |
| `index.pause` / `index.resume` / `index.rebuild` / `index.retryFailed` | – / – / – / `{jobId?}` | void |
| `docs.list` | `{rootId?, query?, limit}` | `DocSummary[]` |
| `docs.get` | `{id}` | `DocDetail` (content for text types, pages for PDF) |
| `docs.save` | `{id, content}` | `DocSummary` |
| `docs.create` | `{title, content?, rootId?}` | `DocSummary` |
| `docs.backlinks` / `docs.related` | `{id}` | `Backlink[]` / `RelatedDoc[]` |
| `docs.suggest` | – | `{titles: {title, aliases}[], tags: string[]}` |
| `docs.reveal` / `docs.openExternal` | `{id}` | void |
| `docs.importPaths` | `{paths: string[]}` | `{opened: DocSummary[], imported: DocSummary[], rejected: string[]}` |
| `docs.pickAndImport` | – | `ImportResult` (native multi-file picker) |
| `docs.resolveLink` | `{target}` | `DocSummary \| null` |
| `capture.quick` | `{text, title?}` | `DocSummary` (Inbox note) |
| `docs.trash` | `{id}` | void (OS Recycle Bin via `shell.trashItem`; `<dataDir>/Trash` without one) |
| `docs.rename` | `{id, newName, updateLinks}` | `{doc, updatedFiles, updatedLinks, linksSkipped}` |
| `chat.regenerate` | `{messageId, strict}` | `{streamId, assistantMessageId}` |
| `chat.saveAsNote` | `{messageId}` | `DocSummary` |
| `clipboard.writeText` | `{text}` | void (the sandboxed renderer has no clipboard permission) |
| `chunks.get` | `{id}` | chunk + doc + neighbours for the inspector |
| `search.query` | `{query, mode, filters, limit, weights?}` | `SearchResponse` |
| `chat.list` / `chat.get` / `chat.create` / `chat.delete` / `chat.setScope` | … | conversations |
| `chat.send` | `{conversationId, text, strict}` | `{streamId, userMessage, assistantMessageId}` |
| `chat.stop` | `{streamId}` | void |
| `graph.get` | `{rootIds?, tags?, threshold, includeSemantic}` | `GraphData` |
| `clip.url` | `{url}` | `DocSummary` |
| `settings.get` / `settings.update` | – / `SettingsPatch` | `PublicSettings` (keys masked) |
| `settings.testProvider` | `{target: 'embedding'\|'llm'}` | `{ok, message, latencyMs}` |
| `providers.detectOllama` | `{baseUrl?}` | `{running, models[]}` |
| `eval.run` | `{datasetPath?}` | `EvalReport` |
| `eval.pickDataset` | – | `string \| null` |
| `window.spotlight` | `{action: 'hide'\|'openMain', route?}` | void |
| `theme.set` | `{source}` | void |

Events (main → renderer, allow-listed): `index.progress`, `chat.stream`, `docs.changed`,
`nav.navigate`, `settings.changed`.

`getPathForFile(file)` is exposed from preload via `webUtils` for drag-and-drop.

## 5. Providers

```ts
interface Embedder { readonly signature: string; readonly dimensions: number;
  embed(texts: string[], signal?: AbortSignal): Promise<Float32Array[]>; }
interface LlmClient { readonly label: string;
  stream(req: { messages: ChatTurn[]; signal: AbortSignal }): AsyncIterable<string>; }
```

- Mock embedder: folds diacritics, lower-cases, drops stopwords; binary features for words (1.0),
  5-letter stems (0.6), and character trigrams (0.15), signed feature hashing into 512 buckets;
  L2-normalizes.
- Mock LLM: reads the numbered context from the prompt, scores sentences by query-term overlap, emits
  up to three sentences with `[n]` citations, streamed in word-sized tokens; without overlap it emits the
  insufficient-evidence sentence. In non-strict mode it prefixes a general-knowledge disclaimer.
- Ollama: `GET /api/tags`, `POST /api/embed`, `POST /api/chat` (NDJSON stream).
- OpenAI-compatible: `POST {base}/embeddings`, `POST {base}/chat/completions` (`stream: true`, SSE),
  `GET {base}/models` for connection tests.

## 6. Renderer

- Views: Onboarding, Search, Notes (editor/preview + backlinks + related), Chat (+ Source Inspector),
  Graph, Health, Eval Lab, Settings. Hash routes (`#/search`, `#/notes/:id`, `#/chat/:id`, …).
- Command palette (`Ctrl/Cmd+K`) overlays every view. The spotlight window loads `#/spotlight`.
- State: small `zustand` stores for navigation, settings, and index status.
- Editor: CodeMirror 6 with markdown language, custom completion sources for `[[` and `#`.
- Preview: `react-markdown` + `remark-gfm` + `remark-math` + `rehype-katex` + `rehype-highlight`, a
  remark plugin that turns wikilinks into internal links, and Mermaid rendering for ```` ```mermaid ````.
- Graph: `d3-force` simulation drawn on `<canvas>` with zoom/pan, hover, click.

## 7. Failure modes

| Failure | Behaviour |
|---|---|
| Corrupted / encrypted / image-only PDF | Job fails with `PDF_ENCRYPTED`, `PDF_INVALID`, or `PDF_NO_TEXT`; other jobs continue; Retry in Health. |
| Invalid YAML frontmatter | Document indexed with body only and a warning stored in `warnings_json`. |
| File deleted while queued | Index job finds no file and converts into a removal. |
| App crash while jobs running | Jobs reset to `pending` on next start and re-run (idempotent by hash). |
| Provider offline (Ollama down) | Embedding job retries with backoff then fails with a clear message; search falls back to lexical-only and reports `vectorError`; chat reports the error on the message. |
| Embedding model changed | Signature mismatch ⇒ vectors cleared, all documents re-queued with `force`. |
| Vector dimension mismatch | Vectors with wrong length are ignored and counted in health metrics. |
| FTS syntax from user input | Impossible by construction (every term quoted); a defensive catch returns zero lexical hits. |
| SSRF attempt / redirect to private IP | `URL_BLOCKED` error; nothing is fetched from the private address. |
| Path traversal in IPC | `PATH_OUTSIDE_ROOT` error; operation not performed. |
| Global shortcut already taken | Registration failure reported in Settings; app keeps running. |
| `safeStorage` unavailable | Saving an API key fails with `SECRET_STORAGE_UNAVAILABLE`; the key is never stored in plaintext. |
| Disk write failure on save | Atomic write (temp file + rename) leaves the original intact; error surfaced in editor. |
| Worker crash | Pool replaces the worker; the in-flight job fails and is retried with backoff. |

## 8. Testing strategy

- `tests/domain/**`: unit + fast-check property tests (chunkers, RRF, cosine, FTS query builder,
  wikilinks, IP classifier, metrics, graph).
- `tests/adapters/**`: parsers with real fixtures (generated PDF, corrupted PDF, DOCX built in-test with
  JSZip), SQLite repositories, providers against a local HTTP server, safe fetch with mocked DNS.
- `tests/application/**`: pipeline integration, job queue (backoff, recovery), concurrency stress,
  chat with mock LLM, eval, path guard, watcher.
- `tests/renderer/**` (jsdom): command palette, citation inspector, markdown editor autocomplete, settings.
- `e2e/**`: Playwright `_electron` launch of the built app with an isolated `CORTEX_USER_DATA`.
