import { statSync } from 'node:fs';
import type { ExtractedLink, FileType, Root, RootKind, SearchFilters } from '../../domain/types';
import { bytesToVector, vectorToBytes } from '../../domain/search/vector';
import { asBytes, asNullableNumber, asNumber, asString, type Database, type Row } from './database';

export interface DocRecord {
  id: string;
  rootId: string;
  path: string;
  relPath: string;
  title: string;
  linkKey: string;
  fileType: FileType;
  ext: string;
  size: number;
  mtimeMs: number;
  contentHash: string;
  frontmatter: Record<string, unknown>;
  pageCount: number | null;
  wordCount: number;
  warnings: string[];
  indexedAt: number;
}

export interface DocWithTags extends DocRecord {
  tags: string[];
}

export interface ChunkRecord {
  seq: number;
  id: string;
  docId: string;
  ordinal: number;
  text: string;
  headingPath: string;
  charStart: number;
  charEnd: number;
  pageStart: number | null;
  pageEnd: number | null;
  lineStart: number | null;
  lineEnd: number | null;
}

export interface ChunkWrite extends Omit<ChunkRecord, 'seq' | 'docId'> {
  embedding: Float32Array | null;
}

export interface PageSpan {
  pageNumber: number;
  start: number;
  end: number;
}

export interface ReplaceDocumentInput {
  doc: DocRecord;
  /** Text chunk offsets refer to, stored for non-text formats (PDF, DOCX). */
  extractedText: string | null;
  pages: PageSpan[] | null;
  chunks: ChunkWrite[];
  tags: string[];
  aliases: { key: string; alias: string }[];
  links: ExtractedLink[];
  docEmbedding: Float32Array | null;
}

export interface BacklinkRow {
  sourceDocId: string;
  title: string;
  relPath: string;
  position: number;
  alias: string | null;
  heading: string | null;
}

const DOC_COLUMNS =
  'd.id, d.root_id, d.path, d.rel_path, d.title, d.link_key, d.file_type, d.ext, d.size, d.mtime_ms, d.content_hash, d.frontmatter_json, d.page_count, d.word_count, d.warnings_json, d.indexed_at';

function parseJson<T>(value: unknown, fallback: T): T {
  try {
    return JSON.parse(asString(value)) as T;
  } catch {
    return fallback;
  }
}

function toDoc(r: Row): DocRecord {
  return {
    id: asString(r['id']),
    rootId: asString(r['root_id']),
    path: asString(r['path']),
    relPath: asString(r['rel_path']),
    title: asString(r['title']),
    linkKey: asString(r['link_key']),
    fileType: asString(r['file_type']) as FileType,
    ext: asString(r['ext']),
    size: asNumber(r['size']),
    mtimeMs: asNumber(r['mtime_ms']),
    contentHash: asString(r['content_hash']),
    frontmatter: parseJson<Record<string, unknown>>(r['frontmatter_json'], {}),
    pageCount: asNullableNumber(r['page_count']),
    wordCount: asNumber(r['word_count']),
    warnings: parseJson<string[]>(r['warnings_json'], []),
    indexedAt: asNumber(r['indexed_at']),
  };
}

function toChunk(r: Row): ChunkRecord {
  return {
    seq: asNumber(r['seq']),
    id: asString(r['id']),
    docId: asString(r['doc_id']),
    ordinal: asNumber(r['ordinal']),
    text: asString(r['text']),
    headingPath: asString(r['heading_path']),
    charStart: asNumber(r['char_start']),
    charEnd: asNumber(r['char_end']),
    pageStart: asNullableNumber(r['page_start']),
    pageEnd: asNullableNumber(r['page_end']),
    lineStart: asNullableNumber(r['line_start']),
    lineEnd: asNullableNumber(r['line_end']),
  };
}

function toRoot(r: Row): Root {
  return { id: asString(r['id']), path: asString(r['path']), label: asString(r['label']), kind: asString(r['kind']) as RootKind, addedAt: asNumber(r['added_at']) };
}

/** Builds a WHERE fragment over `documents d` for search filters. */
export function filterSql(filters: SearchFilters): { where: string; params: (string | number)[] } {
  const clauses: string[] = [];
  const params: (string | number)[] = [];
  const inList = (column: string, values: readonly (string | number)[]): void => {
    clauses.push(`${column} IN (${values.map(() => '?').join(',')})`);
    params.push(...values);
  };
  if (filters.fileTypes?.length) inList('d.file_type', filters.fileTypes);
  if (filters.rootIds?.length) inList('d.root_id', filters.rootIds);
  if (filters.docIds?.length) inList('d.id', filters.docIds);
  if (filters.modifiedAfter !== undefined) {
    clauses.push('d.mtime_ms >= ?');
    params.push(filters.modifiedAfter);
  }
  if (filters.modifiedBefore !== undefined) {
    clauses.push('d.mtime_ms <= ?');
    params.push(filters.modifiedBefore);
  }
  for (const tag of filters.tags ?? []) {
    clauses.push('EXISTS (SELECT 1 FROM doc_tags t WHERE t.doc_id = d.id AND t.tag = ?)');
    params.push(tag.replace(/^#/, '').toLowerCase());
  }
  if (filters.anyTags?.length) {
    clauses.push(`EXISTS (SELECT 1 FROM doc_tags t WHERE t.doc_id = d.id AND t.tag IN (${filters.anyTags.map(() => '?').join(',')}))`);
    params.push(...filters.anyTags.map((t) => t.replace(/^#/, '').toLowerCase()));
  }
  for (const [key, value] of Object.entries(filters.frontmatter ?? {})) {
    // Matches scalar fields exactly (case-insensitive) or any element of an array field.
    clauses.push(
      "(lower(CAST(json_extract(d.frontmatter_json, '$.' || json_quote(?)) AS TEXT)) = lower(?) OR EXISTS (SELECT 1 FROM json_each(d.frontmatter_json, '$.' || json_quote(?)) je WHERE lower(CAST(je.value AS TEXT)) = lower(?)))",
    );
    params.push(key, value, key, value);
  }
  return { where: clauses.length ? clauses.join(' AND ') : '1=1', params };
}

export interface LexicalRow {
  chunkId: string;
  score: number;
  snippet: string;
}

export const SNIPPET_OPEN = '\uE000';
export const SNIPPET_CLOSE = '\uE001';

/** All SQL for Cortex's index lives here; methods are synchronous (node:sqlite). */
export class Store {
  constructor(readonly db: Database) {}

  // ---------- settings / meta ----------
  getSetting<T>(key: string): T | undefined {
    const row = this.db.get<{ value_json: string }>('SELECT value_json FROM settings WHERE key = ?', [key]);
    return row ? (JSON.parse(row.value_json) as T) : undefined;
  }

  setSetting(key: string, value: unknown): void {
    this.db.run('INSERT INTO settings(key, value_json) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json', [key, JSON.stringify(value)]);
  }

  getMeta(key: string): string | null {
    return this.db.get<{ value: string }>('SELECT value FROM meta WHERE key = ?', [key])?.value ?? null;
  }

  setMeta(key: string, value: string | null): void {
    if (value === null) this.db.run('DELETE FROM meta WHERE key = ?', [key]);
    else this.db.run('INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [key, value]);
  }

  // ---------- roots ----------
  listRoots(): (Root & { documentCount: number })[] {
    return this.db
      .all('SELECT r.*, (SELECT COUNT(*) FROM documents d WHERE d.root_id = r.id) AS doc_count FROM roots r ORDER BY r.added_at')
      .map((r) => ({ ...toRoot(r), documentCount: asNumber(r['doc_count']) }));
  }

  getRoot(id: string): Root | null {
    const r = this.db.get('SELECT * FROM roots WHERE id = ?', [id]);
    return r ? toRoot(r) : null;
  }

  getRootByPath(path: string): Root | null {
    const r = this.db.get('SELECT * FROM roots WHERE path = ?', [path]);
    return r ? toRoot(r) : null;
  }

  insertRoot(root: Root): void {
    this.db.run('INSERT INTO roots(id, path, label, kind, added_at) VALUES (?, ?, ?, ?, ?)', [root.id, root.path, root.label, root.kind, root.addedAt]);
  }

  /** Removes a root with all its documents, chunks, FTS rows, and jobs. Returns removed chunk IDs. */
  deleteRoot(id: string): { chunkIds: string[]; docIds: string[] } {
    return this.db.transaction(() => {
      const chunkIds = this.db.all<{ id: string }>('SELECT c.id FROM chunks c JOIN documents d ON d.id = c.doc_id WHERE d.root_id = ?', [id]).map((r) => r.id);
      const docIds = this.db.all<{ id: string }>('SELECT id FROM documents WHERE root_id = ?', [id]).map((r) => r.id);
      this.db.run('DELETE FROM chunks_fts WHERE rowid IN (SELECT c.seq FROM chunks c JOIN documents d ON d.id = c.doc_id WHERE d.root_id = ?)', [id]);
      this.db.run('DELETE FROM jobs WHERE root_id = ?', [id]);
      this.db.run('DELETE FROM roots WHERE id = ?', [id]);
      return { chunkIds, docIds };
    });
  }

  // ---------- documents ----------
  getDoc(id: string): DocRecord | null {
    const r = this.db.get(`SELECT ${DOC_COLUMNS} FROM documents d WHERE d.id = ?`, [id]);
    return r ? toDoc(r) : null;
  }

  getDocByPath(path: string): DocRecord | null {
    const r = this.db.get(`SELECT ${DOC_COLUMNS} FROM documents d WHERE d.path = ?`, [path]);
    return r ? toDoc(r) : null;
  }

  docsForRoot(rootId: string): { id: string; path: string; size: number; mtimeMs: number; contentHash: string }[] {
    return this.db
      .all('SELECT id, path, size, mtime_ms, content_hash FROM documents WHERE root_id = ?', [rootId])
      .map((r) => ({ id: asString(r['id']), path: asString(r['path']), size: asNumber(r['size']), mtimeMs: asNumber(r['mtime_ms']), contentHash: asString(r['content_hash']) }));
  }

  docIdsUnderPath(prefix: string, separator: string): string[] {
    const like = `${prefix.replace(/[\\%_]/g, (c) => `\\${c}`)}${separator === '\\' ? '\\\\' : separator}%`;
    return this.db.all<{ id: string }>("SELECT id FROM documents WHERE path LIKE ? ESCAPE '\\'", [like]).map((r) => r.id);
  }

  listDocs(opts: { rootId?: string; query?: string; tag?: string; limit: number }): DocWithTags[] {
    const clauses: string[] = [];
    const params: (string | number)[] = [];
    if (opts.tag) {
      // doc_tags holds inline #tags and frontmatter tags alike.
      clauses.push('EXISTS (SELECT 1 FROM doc_tags t WHERE t.doc_id = d.id AND t.tag = ?)');
      params.push(opts.tag.replace(/^#/, '').toLowerCase());
    }
    if (opts.rootId) {
      clauses.push('d.root_id = ?');
      params.push(opts.rootId);
    }
    if (opts.query) {
      clauses.push("(d.title LIKE ? ESCAPE '\\' OR d.rel_path LIKE ? ESCAPE '\\')");
      const like = `%${opts.query.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      params.push(like, like);
    }
    params.push(opts.limit);
    const rows = this.db.all(
      `SELECT ${DOC_COLUMNS}, (SELECT group_concat(tag, char(31)) FROM doc_tags t WHERE t.doc_id = d.id) AS tags FROM documents d WHERE ${clauses.length ? clauses.join(' AND ') : '1=1'} ORDER BY d.title COLLATE NOCASE LIMIT ?`,
      params,
    );
    return rows.map((r) => ({ ...toDoc(r), tags: r['tags'] ? asString(r['tags']).split('\u001f') : [] }));
  }

  tagsForDocs(docIds: readonly string[]): Map<string, string[]> {
    const out = new Map<string, string[]>();
    if (docIds.length === 0) return out;
    for (let i = 0; i < docIds.length; i += 500) {
      const batch = docIds.slice(i, i + 500);
      for (const r of this.db.all(`SELECT doc_id, tag FROM doc_tags WHERE doc_id IN (${batch.map(() => '?').join(',')}) ORDER BY tag`, batch)) {
        const id = asString(r['doc_id']);
        const list = out.get(id) ?? [];
        list.push(asString(r['tag']));
        out.set(id, list);
      }
    }
    return out;
  }

  aliasesForDoc(docId: string): string[] {
    return this.db.all<{ alias: string }>('SELECT alias FROM doc_aliases WHERE doc_id = ? ORDER BY alias', [docId]).map((r) => r.alias);
  }

  /**
   * Atomically replaces a document and everything derived from it. Returns chunk IDs that were
   * removed so the in-memory vector index can be updated after commit.
   */
  replaceDocument(input: ReplaceDocumentInput): { removedChunkIds: string[] } {
    return this.db.transaction(() => {
      const removedChunkIds = this.deleteDocumentChildren(input.doc.id);
      const d = input.doc;
      this.db.run(
        `INSERT INTO documents (id, root_id, path, rel_path, title, link_key, file_type, ext, size, mtime_ms, content_hash, frontmatter_json, page_count, word_count, embedding, warnings_json, indexed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET root_id = excluded.root_id, path = excluded.path, rel_path = excluded.rel_path, title = excluded.title, link_key = excluded.link_key,
           file_type = excluded.file_type, ext = excluded.ext, size = excluded.size, mtime_ms = excluded.mtime_ms, content_hash = excluded.content_hash,
           frontmatter_json = excluded.frontmatter_json, page_count = excluded.page_count, word_count = excluded.word_count, embedding = excluded.embedding,
           warnings_json = excluded.warnings_json, indexed_at = excluded.indexed_at`,
        [
          d.id, d.rootId, d.path, d.relPath, d.title, d.linkKey, d.fileType, d.ext, d.size, d.mtimeMs, d.contentHash, JSON.stringify(d.frontmatter), d.pageCount, d.wordCount,
          input.docEmbedding ? vectorToBytes(input.docEmbedding) : null, JSON.stringify(d.warnings), d.indexedAt,
        ],
      );
      for (const c of input.chunks) {
        const { lastInsertRowid } = this.db.run(
          'INSERT INTO chunks (id, doc_id, ordinal, text, heading_path, char_start, char_end, page_start, page_end, line_start, line_end, embedding) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          [c.id, d.id, c.ordinal, c.text, c.headingPath, c.charStart, c.charEnd, c.pageStart, c.pageEnd, c.lineStart, c.lineEnd, c.embedding ? vectorToBytes(c.embedding) : null],
        );
        this.db.run('INSERT INTO chunks_fts(rowid, title, heading, body) VALUES (?, ?, ?, ?)', [lastInsertRowid, d.title, c.headingPath, c.text]);
      }
      this.db.run('UPDATE documents SET extracted_text = ?, pages_json = ? WHERE id = ?', [input.extractedText, input.pages ? JSON.stringify(input.pages) : null, d.id]);
      for (const tag of new Set(input.tags)) this.db.run('INSERT OR IGNORE INTO doc_tags(doc_id, tag) VALUES (?, ?)', [d.id, tag]);
      for (const a of input.aliases) this.db.run('INSERT OR IGNORE INTO doc_aliases(doc_id, alias_key, alias) VALUES (?, ?, ?)', [d.id, a.key, a.alias]);
      for (const l of input.links) {
        this.db.run('INSERT INTO links(source_doc_id, target_key, target_raw, heading, alias, kind, position) VALUES (?, ?, ?, ?, ?, ?, ?)', [d.id, l.targetKey, l.target, l.heading, l.alias, l.kind, l.position]);
      }
      return { removedChunkIds };
    });
  }

  extracted(id: string): { text: string | null; pages: PageSpan[] | null } {
    const r = this.db.get('SELECT extracted_text, pages_json FROM documents WHERE id = ?', [id]);
    if (!r) return { text: null, pages: null };
    return { text: r['extracted_text'] === null ? null : asString(r['extracted_text']), pages: r['pages_json'] === null ? null : parseJson<PageSpan[] | null>(r['pages_json'], null) };
  }

  /** Updates size/mtime of an unchanged document (same content hash). */
  touchDocument(id: string, size: number, mtimeMs: number): void {
    this.db.run('UPDATE documents SET size = ?, mtime_ms = ? WHERE id = ?', [size, mtimeMs, id]);
  }

  private deleteDocumentChildren(docId: string): string[] {
    const chunkIds = this.db.all<{ id: string }>('SELECT id FROM chunks WHERE doc_id = ?', [docId]).map((r) => r.id);
    this.db.run('DELETE FROM chunks_fts WHERE rowid IN (SELECT seq FROM chunks WHERE doc_id = ?)', [docId]);
    this.db.run('DELETE FROM chunks WHERE doc_id = ?', [docId]);
    this.db.run('DELETE FROM doc_tags WHERE doc_id = ?', [docId]);
    this.db.run('DELETE FROM doc_aliases WHERE doc_id = ?', [docId]);
    this.db.run('DELETE FROM links WHERE source_doc_id = ?', [docId]);
    return chunkIds;
  }

  removeDocument(docId: string): { removedChunkIds: string[] } {
    return this.db.transaction(() => {
      const removedChunkIds = this.deleteDocumentChildren(docId);
      this.db.run('DELETE FROM documents WHERE id = ?', [docId]);
      return { removedChunkIds };
    });
  }

  // ---------- chunks & vectors ----------
  getChunk(id: string): ChunkRecord | null {
    const r = this.db.get('SELECT * FROM chunks WHERE id = ?', [id]);
    return r ? toChunk(r) : null;
  }

  getChunks(ids: readonly string[]): Map<string, ChunkRecord> {
    const out = new Map<string, ChunkRecord>();
    for (let i = 0; i < ids.length; i += 500) {
      const batch = ids.slice(i, i + 500);
      if (batch.length === 0) continue;
      for (const r of this.db.all(`SELECT seq, id, doc_id, ordinal, text, heading_path, char_start, char_end, page_start, page_end, line_start, line_end FROM chunks WHERE id IN (${batch.map(() => '?').join(',')})`, batch)) {
        const c = toChunk(r);
        out.set(c.id, c);
      }
    }
    return out;
  }

  chunksForDoc(docId: string): ChunkRecord[] {
    return this.db.all('SELECT seq, id, doc_id, ordinal, text, heading_path, char_start, char_end, page_start, page_end, line_start, line_end FROM chunks WHERE doc_id = ? ORDER BY ordinal', [docId]).map(toChunk);
  }

  *iterateChunkVectors(): Generator<{ id: string; vector: Float32Array }> {
    const stmt = this.db.raw.prepare('SELECT id, embedding FROM chunks WHERE embedding IS NOT NULL');
    for (const r of stmt.iterate()) {
      const bytes = asBytes(r['embedding']);
      if (bytes) yield { id: asString(r['id']), vector: bytesToVector(bytes) };
    }
  }

  /** Document-level vectors; read once at startup to fill the in-memory document index. */
  *iterateDocVectors(): Generator<{ id: string; vector: Float32Array }> {
    const stmt = this.db.raw.prepare('SELECT id, embedding FROM documents WHERE embedding IS NOT NULL');
    for (const r of stmt.iterate()) {
      const bytes = asBytes(r['embedding']);
      if (bytes) yield { id: asString(r['id']), vector: bytesToVector(bytes) };
    }
  }

  chunkIdsMatching(filters: SearchFilters): Set<string> {
    const f = filterSql(filters);
    const params = f.params;
    return new Set(this.db.all<{ id: string }>(`SELECT c.id FROM chunks c JOIN documents d ON d.id = c.doc_id WHERE ${f.where}`, params).map((r) => r.id));
  }

  /** Clears all embeddings (embedding model changed). */
  clearVectors(): void {
    this.db.transaction(() => {
      this.db.run('UPDATE chunks SET embedding = NULL');
      this.db.run('UPDATE documents SET embedding = NULL');
    });
  }

  // ---------- lexical search ----------
  lexicalSearch(ftsQuery: string, filters: SearchFilters, limit: number): LexicalRow[] {
    const f = filterSql(filters);
    const params = [ftsQuery, ...f.params, limit];
    return this.db
      .all(
        `SELECT c.id AS chunk_id, bm25(chunks_fts, 8.0, 4.0, 1.0) AS score,
                snippet(chunks_fts, 2, '${SNIPPET_OPEN}', '${SNIPPET_CLOSE}', '…', 24) AS snip
         FROM chunks_fts
         JOIN chunks c ON c.seq = chunks_fts.rowid
         JOIN documents d ON d.id = c.doc_id
         WHERE chunks_fts MATCH ? AND ${f.where}
         ORDER BY score, c.id
         LIMIT ?`,
        params,
      )
      .map((r) => ({ chunkId: asString(r['chunk_id']), score: -asNumber(r['score']), snippet: asString(r['snip']) }));
  }

  // ---------- links / graph ----------
  backlinks(docId: string): BacklinkRow[] {
    return this.db
      .all(
        `SELECT DISTINCT l.source_doc_id, s.title, s.rel_path, l.position, l.alias, l.heading
         FROM documents t
         JOIN links l ON l.target_key = t.link_key OR l.target_key IN (SELECT alias_key FROM doc_aliases a WHERE a.doc_id = t.id)
         JOIN documents s ON s.id = l.source_doc_id
         WHERE t.id = ? AND s.id <> t.id
         ORDER BY s.title COLLATE NOCASE, l.position`,
        [docId],
      )
      .map((r) => ({
        sourceDocId: asString(r['source_doc_id']),
        title: asString(r['title']),
        relPath: asString(r['rel_path']),
        position: asNumber(r['position']),
        alias: r['alias'] === null ? null : asString(r['alias']),
        heading: r['heading'] === null ? null : asString(r['heading']),
      }));
  }

  /** Resolved explicit edges (source → target document). Ambiguous keys link to every match. */
  resolvedLinks(): { source: string; target: string }[] {
    return this.db
      .all(
        `SELECT DISTINCT l.source_doc_id AS source, t.id AS target FROM links l JOIN documents t ON t.link_key = l.target_key
         UNION
         SELECT DISTINCT l.source_doc_id, a.doc_id FROM links l JOIN doc_aliases a ON a.alias_key = l.target_key`,
      )
      .map((r) => ({ source: asString(r['source']), target: asString(r['target']) }));
  }

  linkedDocIds(docId: string): Set<string> {
    const out = new Set<string>();
    for (const l of this.resolvedLinksFor(docId)) out.add(l);
    for (const b of this.backlinks(docId)) out.add(b.sourceDocId);
    return out;
  }

  private resolvedLinksFor(docId: string): string[] {
    return this.db
      .all<{ target: string }>(
        `SELECT t.id AS target FROM links l JOIN documents t ON t.link_key = l.target_key WHERE l.source_doc_id = ?
         UNION SELECT a.doc_id FROM links l JOIN doc_aliases a ON a.alias_key = l.target_key WHERE l.source_doc_id = ?`,
        [docId, docId],
      )
      .map((r) => r.target);
  }

  countDocsWithLinkKey(key: string): number {
    return asNumber(this.db.get('SELECT COUNT(*) AS n FROM documents WHERE link_key = ?', [key])?.['n']);
  }

  findDocByLinkKey(key: string): DocRecord | null {
    const r =
      this.db.get(`SELECT ${DOC_COLUMNS} FROM documents d WHERE d.link_key = ? ORDER BY d.indexed_at LIMIT 1`, [key]) ??
      this.db.get(`SELECT ${DOC_COLUMNS} FROM documents d JOIN doc_aliases a ON a.doc_id = d.id WHERE a.alias_key = ? LIMIT 1`, [key]);
    return r ? toDoc(r) : null;
  }

  noteSuggestions(): { id: string; title: string; relPath: string; aliases: string[] }[] {
    return this.db
      .all(`SELECT d.id, d.title, d.rel_path, (SELECT group_concat(alias, char(31)) FROM doc_aliases a WHERE a.doc_id = d.id) AS aliases FROM documents d WHERE d.file_type IN ('markdown','docx','pdf','text') ORDER BY d.title COLLATE NOCASE`)
      .map((r) => ({ id: asString(r['id']), title: asString(r['title']), relPath: asString(r['rel_path']), aliases: r['aliases'] ? asString(r['aliases']).split('\u001f') : [] }));
  }

  tagCounts(): { tag: string; count: number }[] {
    return this.db.all('SELECT tag, COUNT(*) AS n FROM doc_tags GROUP BY tag ORDER BY n DESC, tag').map((r) => ({ tag: asString(r['tag']), count: asNumber(r['n']) }));
  }

  // ---------- metrics ----------
  metrics(): { documents: number; chunks: number; vectors: number; links: number; tags: number; dbBytes: number; byType: Record<string, number> } {
    const count = (sql: string): number => asNumber(this.db.get(sql)?.['n']);
    const byType: Record<string, number> = {};
    for (const r of this.db.all('SELECT file_type, COUNT(*) AS n FROM documents GROUP BY file_type')) byType[asString(r['file_type'])] = asNumber(r['n']);
    let dbBytes = 0;
    if (this.db.path !== ':memory:') {
      for (const suffix of ['', '-wal', '-shm']) {
        try {
          dbBytes += statSync(this.db.path + suffix).size;
        } catch {
          // file may not exist (e.g. no WAL yet)
        }
      }
    }
    return {
      documents: count('SELECT COUNT(*) AS n FROM documents'),
      chunks: count('SELECT COUNT(*) AS n FROM chunks'),
      vectors: count('SELECT COUNT(*) AS n FROM chunks WHERE embedding IS NOT NULL'),
      links: count('SELECT COUNT(*) AS n FROM links'),
      tags: count('SELECT COUNT(DISTINCT tag) AS n FROM doc_tags'),
      dbBytes,
      byType,
    };
  }
}
