import path from 'node:path';
import { countWords, linkKeyForFileName, normalizeKey, normalizeTag } from '../../domain/text';
import type { Root } from '../../domain/types';
import type { IngestResult } from '../../ports';
import type { DocRecord, PageSpan, Store } from '../../adapters/sqlite/store';
import { joinPdfPages } from '../../domain/chunking/chunker';
import { docIdForPath } from '../ids';
import type { VectorStore } from '../index/vectorStore';
import type { EventBus } from '../events';

/**
 * Applies ingestion results on the single writer thread: one transaction per document, then the
 * in-memory vector index is updated and a docs.changed event is emitted.
 */
export class IndexWriter {
  constructor(
    private readonly store: Store,
    private readonly vectors: VectorStore,
    /** Document-level vectors (related notes, graph); kept in sync incrementally. */
    private readonly docVectors: VectorStore,
    private readonly events: EventBus,
    private readonly currentSignature: () => string,
    private readonly now: () => number = Date.now,
  ) {}

  apply(result: IngestResult, root: Root): 'indexed' | 'unchanged' | 'removed' {
    if (result.status === 'missing') {
      this.removePath(result.path);
      return 'removed';
    }
    const id = docIdForPath(result.path);
    if (result.status === 'unchanged') {
      this.store.touchDocument(id, result.size, result.mtimeMs);
      return 'unchanged';
    }
    const p = result.parsed;
    const fileName = path.basename(result.path);
    const relPath = path.relative(root.path, result.path).split(path.sep).join('/');
    const linkKey = linkKeyForFileName(fileName);
    const aliasSet = new Map<string, string>();
    // Frontmatter aliases and a title that differs from the file name also resolve [[links]].
    for (const a of [...p.aliases, ...(p.fileType === 'markdown' || p.fileType === 'docx' ? [p.title] : [])]) {
      const key = normalizeKey(a);
      if (key && key !== linkKey) aliasSet.set(key, a);
    }
    const signatureOk = result.embeddingSignature === this.currentSignature();
    const doc: DocRecord = {
      id,
      rootId: root.id,
      path: result.path,
      relPath,
      title: p.title,
      linkKey,
      fileType: p.fileType,
      ext: path.extname(fileName).toLowerCase(),
      size: result.size,
      mtimeMs: result.mtimeMs,
      contentHash: result.contentHash,
      frontmatter: p.frontmatter,
      pageCount: p.pages?.length ?? null,
      wordCount: countWords(p.bodyStart > 0 ? p.text.slice(p.bodyStart) : p.text),
      warnings: p.warnings,
      indexedAt: this.now(),
    };
    let pages: PageSpan[] | null = null;
    if (p.pages) {
      const { offsets } = joinPdfPages(p.pages);
      pages = p.pages.map((pg, i) => ({ pageNumber: pg.pageNumber, start: offsets[i] ?? 0, end: (offsets[i] ?? 0) + pg.text.length }));
    }
    const { removedChunkIds } = this.store.replaceDocument({
      doc,
      extractedText: p.fileType === 'pdf' || p.fileType === 'docx' ? p.text : null,
      pages,
      chunks: result.chunks.map((c) => ({ ...c, embedding: signatureOk ? c.embedding : null })),
      tags: p.tags.map(normalizeTag).filter(Boolean),
      aliases: [...aliasSet].map(([key, alias]) => ({ key, alias })),
      links: p.links,
      docEmbedding: signatureOk ? result.docEmbedding : null,
    });
    this.vectors.remove(removedChunkIds);
    if (signatureOk) for (const c of result.chunks) if (c.embedding) this.vectors.upsert(c.id, c.embedding);
    if (signatureOk && result.docEmbedding) this.docVectors.upsert(id, result.docEmbedding);
    else this.docVectors.remove([id]);
    this.events.emit('docs.changed', { docIds: [id], removed: [] });
    return 'indexed';
  }

  removePath(filePath: string): boolean {
    const doc = this.store.getDocByPath(filePath);
    if (!doc) return false;
    const { removedChunkIds } = this.store.removeDocument(doc.id);
    this.vectors.remove(removedChunkIds);
    this.docVectors.remove([doc.id]);
    this.events.emit('docs.changed', { docIds: [], removed: [doc.id] });
    return true;
  }

  /** Drops in-memory vectors of rows already deleted in SQLite (root removal cascades). */
  forget(chunkIds: readonly string[], docIds: readonly string[]): void {
    this.vectors.remove(chunkIds);
    this.docVectors.remove(docIds);
  }

  /** Removes every indexed document under a deleted directory. */
  removeDirectory(dirPath: string): number {
    const ids = this.store.docIdsUnderPath(dirPath, path.sep);
    for (const id of ids) {
      const { removedChunkIds } = this.store.removeDocument(id);
      this.vectors.remove(removedChunkIds);
      this.docVectors.remove([id]);
    }
    if (ids.length) this.events.emit('docs.changed', { docIds: [], removed: ids });
    return ids.length;
  }
}
