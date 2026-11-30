import { FlaskConical, FolderOpen, Play } from 'lucide-react';
import { Fragment, useState } from 'react';
import type { EvalReport } from '../../../shared/schemas';
import { Empty, ErrorNote, Spinner } from '../components/common';
import { errorText, invoke } from '../lib/api';
import { pct } from '../lib/format';
import { useAppStore } from '../lib/store';

const METRICS = [
  ['recall5', 'Recall@5'],
  ['recall10', 'Recall@10'],
  ['mrr', 'MRR'],
  ['ndcg10', 'NDCG@10'],
] as const;

/** Retrieval Evaluation Lab: compares lexical-only, vector-only, and hybrid RRF on a JSONL benchmark. */
export function EvalView() {
  const info = useAppStore((s) => s.info);
  const [dataset, setDataset] = useState<string | null>(null);
  const [report, setReport] = useState<EvalReport | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const path = dataset ?? info?.sampleDatasetPath ?? null;

  const run = (): void => {
    setRunning(true);
    setError(null);
    invoke('eval.run', dataset ? { datasetPath: dataset } : {})
      .then(setReport)
      .catch((e: unknown) => setError(errorText(e)))
      .finally(() => setRunning(false));
  };

  const best = (key: (typeof METRICS)[number][0]): number => Math.max(...(report?.modes.map((m) => m.summary[key]) ?? [0]));

  return (
    <div className="h-full overflow-y-auto p-6">
      <div className="mx-auto max-w-5xl space-y-5">
        <div>
          <h1 className="text-xl font-bold">Retrieval Evaluation Lab</h1>
          <p className="text-sm text-slate-500">
            Runs every query in a JSONL file (<code className="font-mono">{'{"query": "...", "expectedDocs": ["notes/x.md"]}'}</code>) and compares lexical (BM25), vector, and hybrid RRF retrieval. Same metrics as <code className="font-mono">npm run eval</code>.
          </p>
        </div>
        <div className="card flex flex-wrap items-center gap-2">
          <span className="label mb-0">Dataset</span>
          <code className="min-w-0 flex-1 truncate font-mono text-xs" title={path ?? ''}>
            {path ?? 'No dataset'}
          </code>
          <button type="button" className="btn" onClick={() => invoke('eval.pickDataset').then((p) => p && setDataset(p)).catch((e: unknown) => setError(errorText(e)))}>
            <FolderOpen size={14} /> Choose…
          </button>
          <button type="button" className="btn btn-primary" onClick={run} disabled={running || !path} data-testid="run-eval">
            <Play size={14} /> Run benchmark
          </button>
        </div>
        {running && <Spinner label="Running queries in three modes…" />}
        {error && <ErrorNote message={error} />}
        {!report && !running && <Empty title="No results yet" icon={<FlaskConical size={28} className="text-slate-300" />}>Load the sample vault and run its bundled benchmark, or choose your own dataset.</Empty>}
        {report && (
          <>
            {report.missingDocs.length > 0 && <ErrorNote message={`Expected documents not found in the index: ${report.missingDocs.join(', ')}`} />}
            <div className="card overflow-x-auto" data-testid="eval-summary">
              <p className="mb-2 text-xs text-slate-500">
                {report.cases} queries · embedding {report.embedding}
              </p>
              <table className="w-full text-sm">
                <thead className="text-left text-xs text-slate-500">
                  <tr>
                    <th className="py-1">Mode</th>
                    {METRICS.map(([, label]) => (
                      <th key={label}>{label}</th>
                    ))}
                    <th>Time</th>
                  </tr>
                </thead>
                <tbody>
                  {report.modes.map((m) => (
                    <tr key={m.mode} className="border-t border-slate-100 dark:border-slate-800">
                      <td className="py-2 font-semibold capitalize">{m.mode}</td>
                      {METRICS.map(([key]) => (
                        <td key={key} className="pr-4">
                          <div className="flex items-center gap-2">
                            <div className="h-2 w-24 overflow-hidden rounded bg-slate-100 dark:bg-slate-800">
                              <div className={`h-full ${m.summary[key] === best(key) ? 'bg-emerald-500' : 'bg-brand-500'}`} style={{ width: `${m.summary[key] * 100}%` }} />
                            </div>
                            <span className="font-mono text-xs">{pct(m.summary[key])}</span>
                          </div>
                        </td>
                      ))}
                      <td className="font-mono text-xs">{m.tookMs} ms</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="card overflow-x-auto">
              <h2 className="mb-2 font-semibold">Per query (hybrid vs lexical vs vector MRR)</h2>
              <table className="w-full text-sm">
                <thead className="text-left text-xs text-slate-500">
                  <tr>
                    <th className="py-1">Query</th>
                    {report.modes.map((m) => (
                      <th key={m.mode} className="capitalize">
                        {m.mode}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {report.modes[0]?.perCase.map((c, i) => (
                    <Fragment key={c.query}>
                      <tr className="cursor-pointer border-t border-slate-100 hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800/50" onClick={() => setOpen(open === i ? null : i)}>
                        <td className="py-1.5 pr-2">{c.query}</td>
                        {report.modes.map((m) => {
                          const v = m.perCase[i]?.mrr ?? 0;
                          return (
                            <td key={m.mode} className={`font-mono text-xs ${v === 1 ? 'text-emerald-600' : v === 0 ? 'text-red-600' : ''}`}>
                              {v.toFixed(2)}
                            </td>
                          );
                        })}
                      </tr>
                      {open === i && (
                        <tr>
                          <td colSpan={report.modes.length + 1} className="bg-slate-50 px-3 py-2 text-xs dark:bg-slate-900">
                            <div>
                              <b>Expected:</b> {c.expectedDocs.join(', ')}
                            </div>
                            {report.modes.map((m) => (
                              <div key={m.mode}>
                                <b className="capitalize">{m.mode}:</b> {(m.perCase[i]?.retrieved ?? []).slice(0, 5).join(' → ')}
                              </div>
                            ))}
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
