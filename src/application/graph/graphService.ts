import { buildGraph, nearestDocuments, type GraphData } from '../../domain/graph/graph';
import { collapseWhitespace } from '../../domain/text';
import { CortexError } from '../../domain/errors';
import type { Store } from '../../adapters/sqlite/store';
import type { Backlink, RelatedDoc } from '../../shared/schemas';

export interface GraphQuery {
  rootIds?: string[];
  tags?: string[];
  threshold?: number;
  includeSemantic: boolean;
}

/** Backlinks, semantic neighbours ("related notes"), and the knowledge graph. */
export class GraphService {
  constructor(private readonly store: Store, private readonly defaults: () => { semanticThreshold: number; maxNeighbors: number }) {}

  backlinks(docId: string): Backlink[] {
    if (!this.store.getDoc(docId)) throw new CortexError('NOT_FOUND', 'Document not found');
    const out: Backlink[] = [];
    const chunkCache = new Map<string, ReturnType<Store['chunksForDoc']>>();
    for (const b of this.store.backlinks(docId)) {
      let chunks = chunkCache.get(b.sourceDocId);
      if (!chunks) {
        chunks = this.store.chunksForDoc(b.sourceDocId);
        chunkCache.set(b.sourceDocId, chunks);
      }
      const chunk = chunks.find((c) => c.charStart <= b.position && b.position < c.charEnd);
      let context = '';
      if (chunk) {
        const rel = b.position - chunk.charStart;
        const start = Math.max(0, chunk.text.lastIndexOf('\n', rel) + 1, rel - 120);
        const endNl = chunk.text.indexOf('\n', rel);
        const end = Math.min(chunk.text.length, endNl === -1 ? chunk.text.length : endNl, rel + 160);
        context = `${start > 0 && chunk.text[start - 1] !== '\n' ? '…' : ''}${collapseWhitespace(chunk.text.slice(start, end))}`;
      }
      out.push({ docId: b.sourceDocId, title: b.title, relPath: b.relPath, context, alias: b.alias, heading: b.heading });
    }
    return out;
  }

  related(docId: string, limit: number): RelatedDoc[] {
    const doc = this.store.getDoc(docId);
    if (!doc) throw new CortexError('NOT_FOUND', 'Document not found');
    const target = this.store.docVector(docId);
    if (!target) return [];
    const exclude = this.store.linkedDocIds(docId);
    exclude.add(docId);
    const candidates = this.store.docVectors().map((d) => ({ id: d.id, embedding: d.vector }));
    const docs = new Map(this.store.listDocs({ limit: 100_000 }).map((d) => [d.id, d]));
    return nearestDocuments(target, candidates, { exclude, limit, minScore: 0.05 })
      .map((n) => {
        const d = docs.get(n.id);
        return d ? { docId: d.id, title: d.title, relPath: d.relPath, score: Math.round(n.score * 1000) / 1000 } : null;
      })
      .filter((r): r is RelatedDoc => r !== null);
  }

  graph(q: GraphQuery): GraphData {
    const defaults = this.defaults();
    const docs = this.store.listDocs({ limit: 100_000 });
    const vectors = new Map(this.store.docVectors().map((d) => [d.id, d.vector]));
    return buildGraph(
      docs.map((d) => ({ id: d.id, title: d.title, rootId: d.rootId, relPath: d.relPath, fileType: d.fileType, tags: d.tags, embedding: vectors.get(d.id) ?? null })),
      this.store.resolvedLinks(),
      { rootIds: q.rootIds, tags: q.tags, includeSemantic: q.includeSemantic, threshold: q.threshold ?? defaults.semanticThreshold, maxNeighbors: defaults.maxNeighbors },
    );
  }
}
