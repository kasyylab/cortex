import { buildFtsQuery, positiveTerms } from '../../domain/search/ftsQuery';
import { highlightTerms, parseMarkedSnippet } from '../../domain/search/highlight';
import { rrfFuse } from '../../domain/search/rrf';
import { errorMessage } from '../../domain/errors';
import { DEFAULT_RRF, type RrfWeights, type SearchFilters, type SearchMode } from '../../domain/types';
import type { Embedder, Logger } from '../../ports';
import { SNIPPET_CLOSE, SNIPPET_OPEN, type Store } from '../../adapters/sqlite/store';
import type { SearchResponse, SearchResultDto } from '../../shared/schemas';
import type { VectorStore } from '../index/vectorStore';

export interface SearchInput {
  query: string;
  mode: SearchMode;
  filters: SearchFilters;
  limit: number;
  weights?: RrfWeights;
  prefix?: boolean;
}

export interface SearchDeps {
  store: Store;
  vectors: VectorStore;
  embedder: () => Embedder;
  weights: () => RrfWeights;
  candidatePool: () => number;
  logger: Logger;
}

function hasFilters(f: SearchFilters): boolean {
  return Boolean(f.fileTypes?.length || f.rootIds?.length || f.tags?.length || f.anyTags?.length || f.docIds?.length || f.modifiedAfter !== undefined || f.modifiedBefore !== undefined || Object.keys(f.frontmatter ?? {}).length);
}

/** Hybrid search: FTS5 BM25 + cosine over Float32Array vectors, fused with weighted RRF. */
export class SearchService {
  constructor(private readonly deps: SearchDeps) {}

  async search(input: SearchInput): Promise<SearchResponse> {
    const started = performance.now();
    const query = input.query.trim();
    const empty: SearchResponse = { query, mode: input.mode, results: [], lexicalCount: 0, vectorCount: 0, tookMs: 0, ftsQuery: null, vectorError: null };
    if (query === '') return empty;
    const weights = input.weights ?? this.deps.weights() ?? DEFAULT_RRF;
    const pool = Math.max(input.limit * 2, this.deps.candidatePool());

    let ftsQuery: string | null = null;
    let lexical: { chunkId: string; score: number; snippet: string }[] = [];
    if (input.mode !== 'vector') {
      ftsQuery = buildFtsQuery(query, { prefixLast: input.prefix ?? false });
      if (ftsQuery) {
        try {
          lexical = this.deps.store.lexicalSearch(ftsQuery, input.filters, pool);
        } catch (err) {
          // Unreachable by construction (all terms are quoted); kept as a last line of defence.
          this.deps.logger.warn('Lexical search failed', { error: errorMessage(err) });
          lexical = [];
        }
      }
    }

    let vector: { id: string; score: number }[] = [];
    let vectorError: string | null = null;
    if (input.mode !== 'lexical' && this.deps.vectors.size > 0) {
      try {
        const [q] = await this.deps.embedder().embed([query]);
        if (q) {
          const allowed = hasFilters(input.filters) ? this.deps.store.chunkIdsMatching(input.filters) : null;
          vector = this.deps.vectors.search(q, pool, allowed);
          if (q.length !== this.deps.vectors.dimensions) vectorError = `Query embedding has ${q.length} dimensions but the index has ${this.deps.vectors.dimensions}; rebuild the index.`;
        }
      } catch (err) {
        vectorError = errorMessage(err);
      }
    }

    const fused = rrfFuse(
      [
        { ids: lexical.map((l) => l.chunkId), weight: input.mode === 'vector' ? 0 : weights.lexical },
        { ids: vector.map((v) => v.id), weight: input.mode === 'lexical' ? 0 : weights.vector },
      ],
      weights.k,
    )
      .filter((f) => f.score > 0)
      .slice(0, input.limit);

    const chunks = this.deps.store.getChunks(fused.map((f) => f.id));
    const docIds = [...new Set([...chunks.values()].map((c) => c.docId))];
    const docs = new Map(docIds.map((id) => [id, this.deps.store.getDoc(id)]));
    const tags = this.deps.store.tagsForDocs(docIds);
    const lexById = new Map(lexical.map((l) => [l.chunkId, l]));
    const vecById = new Map(vector.map((v) => [v.id, v]));
    const terms = positiveTerms(query);

    const results: SearchResultDto[] = [];
    for (const f of fused) {
      const c = chunks.get(f.id);
      const d = c ? docs.get(c.docId) : null;
      if (!c || !d) continue;
      const lex = lexById.get(f.id);
      const snippet = lex?.snippet ? parseMarkedSnippet(lex.snippet, SNIPPET_OPEN, SNIPPET_CLOSE) : highlightTerms(c.text, terms);
      results.push({
        chunkId: c.id,
        docId: d.id,
        title: d.title,
        relPath: d.relPath,
        fileType: d.fileType,
        headingPath: c.headingPath,
        pageStart: c.pageStart,
        lineStart: c.lineStart,
        snippet,
        text: c.text,
        tags: tags.get(d.id) ?? [],
        lexicalRank: f.ranks[0] ?? null,
        vectorRank: f.ranks[1] ?? null,
        lexicalScore: lex ? lex.score : null,
        vectorScore: vecById.get(f.id)?.score ?? null,
        rrfScore: f.score,
      });
    }
    return {
      query,
      mode: input.mode,
      results,
      lexicalCount: lexical.length,
      vectorCount: vector.length,
      tookMs: Math.round((performance.now() - started) * 100) / 100,
      ftsQuery,
      vectorError,
    };
  }
}
