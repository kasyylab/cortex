export interface ScoreBreakdownProps {
  lexicalRank: number | null;
  vectorRank: number | null;
  rrfScore: number;
  vectorScore?: number | null;
  lexicalScore?: number | null;
}

/** Transparent hybrid score: lexical rank, vector rank (and cosine), and fused RRF score. */
export function ScoreBreakdown({ lexicalRank, vectorRank, rrfScore, vectorScore, lexicalScore }: ScoreBreakdownProps) {
  return (
    <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px] text-slate-500" data-testid="score-breakdown">
      <span className={`rounded px-1.5 py-0.5 ${lexicalRank ? 'bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300' : 'bg-slate-100 dark:bg-slate-800'}`} title={lexicalScore !== null && lexicalScore !== undefined ? `BM25 ${lexicalScore.toFixed(3)}` : 'No lexical match'}>
        BM25 #{lexicalRank ?? '–'}
      </span>
      <span className={`rounded px-1.5 py-0.5 ${vectorRank ? 'bg-violet-100 text-violet-800 dark:bg-violet-500/15 dark:text-violet-300' : 'bg-slate-100 dark:bg-slate-800'}`} title={vectorScore !== null && vectorScore !== undefined ? `cosine ${vectorScore.toFixed(3)}` : 'Not in vector top results'}>
        vec #{vectorRank ?? '–'}
        {vectorScore !== null && vectorScore !== undefined && ` (${vectorScore.toFixed(2)})`}
      </span>
      <span className="rounded bg-brand-100 px-1.5 py-0.5 text-brand-700 dark:bg-brand-500/20 dark:text-brand-100">RRF {rrfScore.toFixed(4)}</span>
    </div>
  );
}
