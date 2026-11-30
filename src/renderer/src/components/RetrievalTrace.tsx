import { ChevronDown, ChevronRight, Search } from 'lucide-react';
import { useState } from 'react';
import type { RetrievalTrace as Trace } from '../../../shared/schemas';
import { ScoreBreakdown } from './ScoreBreakdown';

/** Collapsible panel: original question, (rewritten) search query, retrieved chunks with scores, timings. */
export function RetrievalTrace({ trace, onOpenChunk }: { trace: Trace; onOpenChunk: (chunkId: string, index: number) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="mt-2 rounded-md border border-slate-200 text-xs dark:border-slate-800" data-testid="retrieval-trace">
      <button type="button" className="flex w-full items-center gap-1.5 px-2 py-1.5 text-left text-slate-500 hover:text-slate-800 dark:hover:text-slate-200" onClick={() => setOpen(!open)} aria-expanded={open}>
        {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        <Search size={12} /> Retrieval trace · {trace.chunks.length} chunks · {trace.retrievalMs} ms retrieval · {trace.generationMs} ms generation
        {trace.strict && <span className="chip ml-auto">strict</span>}
      </button>
      {open && (
        <div className="space-y-2 border-t border-slate-200 px-3 py-2 dark:border-slate-800">
          <dl className="grid grid-cols-[8rem_1fr] gap-x-2 gap-y-1">
            <dt className="text-slate-400">Question</dt>
            <dd className="selectable">{trace.question}</dd>
            <dt className="text-slate-400">Search query</dt>
            <dd className="selectable" data-testid="trace-query">
              {trace.searchQuery} {trace.rewritten && <span className="chip">rewritten</span>}
            </dd>
            <dt className="text-slate-400">FTS5 query</dt>
            <dd className="selectable font-mono">{trace.ftsQuery ?? '—'}</dd>
            <dt className="text-slate-400">Scope</dt>
            <dd>
              {trace.scope.kind}
              {trace.scope.kind === 'tags' && `: ${trace.scope.tags.map((t) => `#${t}`).join(', ')}`}
              {trace.scope.kind === 'docs' && `: ${trace.scope.docIds.length} pinned`}
              {trace.scope.kind === 'roots' && `: ${trace.scope.rootIds.length} folder(s)`}
            </dd>
            <dt className="text-slate-400">Models</dt>
            <dd className="font-mono">
              {trace.llm} · {trace.embedding}
            </dd>
            {trace.vectorError && (
              <>
                <dt className="text-amber-600">Vector search</dt>
                <dd className="text-amber-600">{trace.vectorError} (lexical results only)</dd>
              </>
            )}
            {trace.invalidCitations.length > 0 && (
              <>
                <dt className="text-amber-600">Removed citations</dt>
                <dd className="text-amber-600">{trace.invalidCitations.map((n) => `[${n}]`).join(' ')} did not match any retrieved chunk</dd>
              </>
            )}
          </dl>
          <ol className="space-y-1">
            {trace.chunks.map((c) => (
              <li key={c.chunkId} className="flex items-center gap-2">
                <button type="button" className="w-6 shrink-0 rounded bg-slate-100 text-center font-semibold hover:bg-brand-500 hover:text-white dark:bg-slate-800" onClick={() => onOpenChunk(c.chunkId, c.index)}>
                  {c.index}
                </button>
                <span className="min-w-0 flex-1 truncate" title={c.headingPath}>
                  {c.headingPath || c.title}
                </span>
                <ScoreBreakdown lexicalRank={c.lexicalRank} vectorRank={c.vectorRank} rrfScore={c.rrfScore} vectorScore={c.vectorScore} />
              </li>
            ))}
          </ol>
        </div>
      )}
    </div>
  );
}
