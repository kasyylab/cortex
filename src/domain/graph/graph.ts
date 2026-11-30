import { dot } from '../search/vector';

export interface GraphDocInput {
  id: string;
  title: string;
  rootId: string;
  relPath: string;
  fileType: string;
  tags: string[];
  /** Unit-length document embedding, if available. */
  embedding: Float32Array | null;
}

export interface GraphNode {
  id: string;
  title: string;
  rootId: string;
  relPath: string;
  fileType: string;
  tags: string[];
  degree: number;
  linkDegree: number;
  orphan: boolean;
}

export interface GraphEdge {
  source: string;
  target: string;
  kind: 'link' | 'semantic';
  weight: number;
}

export interface GraphData {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

export interface GraphOptions {
  rootIds?: readonly string[];
  tags?: readonly string[];
  includeSemantic: boolean;
  /** Minimum cosine similarity for semantic edges. */
  threshold: number;
  /** Maximum semantic neighbours per node. */
  maxNeighbors: number;
}

const pairKey = (a: string, b: string): string => (a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`);

/** Top semantic neighbours of one document (excluding itself). */
export function nearestDocuments(
  target: Float32Array,
  candidates: readonly { id: string; embedding: Float32Array | null }[],
  opts: { exclude: ReadonlySet<string>; limit: number; minScore: number },
): { id: string; score: number }[] {
  const scored: { id: string; score: number }[] = [];
  for (const c of candidates) {
    if (opts.exclude.has(c.id) || !c.embedding || c.embedding.length !== target.length) continue;
    const score = dot(target, c.embedding);
    if (score >= opts.minScore) scored.push({ id: c.id, score });
  }
  return scored.sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1)).slice(0, opts.limit);
}

/**
 * Builds the knowledge graph: explicit link edges (deduplicated, undirected, self-links dropped) plus
 * optional semantic edges between the most similar documents that are not already linked.
 */
export function buildGraph(docs: readonly GraphDocInput[], links: readonly { source: string; target: string }[], opts: GraphOptions): GraphData {
  const tagFilter = opts.tags && opts.tags.length > 0 ? new Set(opts.tags.map((t) => t.toLowerCase())) : null;
  const rootFilter = opts.rootIds && opts.rootIds.length > 0 ? new Set(opts.rootIds) : null;
  const included = docs.filter((d) => (!rootFilter || rootFilter.has(d.rootId)) && (!tagFilter || d.tags.some((t) => tagFilter.has(t.toLowerCase()))));
  const ids = new Set(included.map((d) => d.id));

  const edges: GraphEdge[] = [];
  const seen = new Set<string>();
  for (const l of links) {
    if (l.source === l.target || !ids.has(l.source) || !ids.has(l.target)) continue;
    const key = pairKey(l.source, l.target);
    if (seen.has(key)) continue;
    seen.add(key);
    edges.push({ source: l.source, target: l.target, kind: 'link', weight: 1 });
  }
  const linkDegree = new Map<string, number>();
  for (const e of edges) {
    linkDegree.set(e.source, (linkDegree.get(e.source) ?? 0) + 1);
    linkDegree.set(e.target, (linkDegree.get(e.target) ?? 0) + 1);
  }

  if (opts.includeSemantic) {
    for (const d of included) {
      if (!d.embedding) continue;
      const neighbors = nearestDocuments(d.embedding, included, { exclude: new Set([d.id]), limit: opts.maxNeighbors, minScore: opts.threshold });
      for (const n of neighbors) {
        const key = pairKey(d.id, n.id);
        if (seen.has(key)) continue;
        seen.add(key);
        edges.push({ source: d.id, target: n.id, kind: 'semantic', weight: n.score });
      }
    }
  }

  const degree = new Map<string, number>();
  for (const e of edges) {
    degree.set(e.source, (degree.get(e.source) ?? 0) + 1);
    degree.set(e.target, (degree.get(e.target) ?? 0) + 1);
  }
  const nodes: GraphNode[] = included.map((d) => ({
    id: d.id,
    title: d.title,
    rootId: d.rootId,
    relPath: d.relPath,
    fileType: d.fileType,
    tags: d.tags,
    degree: degree.get(d.id) ?? 0,
    linkDegree: linkDegree.get(d.id) ?? 0,
    orphan: (linkDegree.get(d.id) ?? 0) === 0,
  }));
  return { nodes, edges };
}
