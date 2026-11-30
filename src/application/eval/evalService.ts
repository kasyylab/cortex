import { readFile } from 'node:fs/promises';
import { averageMetrics, parseEvalJsonl, scoreCase, type CaseResult } from '../../domain/eval/metrics';
import { CortexError } from '../../domain/errors';
import type { SearchMode } from '../../domain/types';
import type { Store } from '../../adapters/sqlite/store';
import type { EvalReport } from '../../shared/schemas';
import type { SearchService } from '../search/searchService';

/**
 * Retrieval evaluation: runs each query in lexical, vector, and hybrid mode and computes
 * Recall@5, Recall@10, MRR, and NDCG@10 against expected documents (vault-relative paths).
 */
export class EvalService {
  constructor(private readonly search: SearchService, private readonly store: Store, private readonly embeddingSignature: () => string) {}

  async run(datasetPath: string, opts: { modes?: SearchMode[]; rootId?: string } = {}): Promise<EvalReport> {
    let source: string;
    try {
      source = await readFile(datasetPath, 'utf8');
    } catch {
      throw new CortexError('NOT_FOUND', `Dataset not found: ${datasetPath}`);
    }
    let cases;
    try {
      cases = parseEvalJsonl(source);
    } catch (err) {
      throw new CortexError('VALIDATION', `Invalid dataset: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (cases.length === 0) throw new CortexError('VALIDATION', 'Dataset contains no queries');
    const known = new Set(this.store.listDocs({ limit: 100_000, rootId: opts.rootId }).map((d) => d.relPath.toLowerCase()));
    const missingDocs = [...new Set(cases.flatMap((c) => c.expectedDocs))].filter((d) => !known.has(d.toLowerCase()));
    const modes = opts.modes ?? ['lexical', 'vector', 'hybrid'];
    const report: EvalReport = { datasetPath, cases: cases.length, missingDocs, modes: [], embedding: this.embeddingSignature(), ranAt: Date.now() };
    for (const mode of modes) {
      const started = performance.now();
      const perCase: CaseResult[] = [];
      for (const c of cases) {
        const res = await this.search.search({ query: c.query, mode, filters: opts.rootId ? { rootIds: [opts.rootId] } : {}, limit: 30 });
        const retrieved = res.results.map((r) => r.relPath.toLowerCase());
        perCase.push(scoreCase({ query: c.query, expectedDocs: c.expectedDocs.map((d) => d.toLowerCase()) }, retrieved));
      }
      report.modes.push({ mode, summary: averageMetrics(perCase), perCase, tookMs: Math.round(performance.now() - started) });
    }
    return report;
  }
}

export function formatReport(report: EvalReport): string {
  const pct = (n: number): string => `${(n * 100).toFixed(1)}%`.padStart(7);
  const lines = [
    `Dataset: ${report.datasetPath} (${report.cases} queries)  embedding: ${report.embedding}`,
    '',
    'Mode      Recall@5  Recall@10      MRR  NDCG@10   time',
    '--------  --------  ---------  -------  -------  -----',
    ...report.modes.map((m) => `${m.mode.padEnd(8)}  ${pct(m.summary.recall5)}   ${pct(m.summary.recall10)}  ${pct(m.summary.mrr)}  ${pct(m.summary.ndcg10)}  ${String(m.tookMs).padStart(4)}ms`),
  ];
  if (report.missingDocs.length) lines.push('', `Warning: expected documents not in the index: ${report.missingDocs.join(', ')}`);
  return lines.join('\n');
}
