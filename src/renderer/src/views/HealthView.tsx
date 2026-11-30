import { Pause, Play, PlugZap, RefreshCw, RotateCcw, Server } from 'lucide-react';
import { useState } from 'react';
import type { OllamaDetection, ProviderTestResult } from '../../../shared/schemas';
import { ErrorNote, Spinner } from '../components/common';
import { errorText, invoke, useEvent, useIpc } from '../lib/api';
import { basename, formatBytes, relativeTime } from '../lib/format';
import { useAppStore } from '../lib/store';

export function HealthView() {
  const status = useIpc('index.status', undefined);
  const settings = useAppStore((s) => s.settings);
  const toast = useAppStore((s) => s.toast);
  const [tests, setTests] = useState<Record<string, ProviderTestResult | 'running'>>({});
  const [ollama, setOllama] = useState<OllamaDetection | 'running' | null>(null);
  const [lastRefresh, setLastRefresh] = useState(0);

  useEvent('index.progress', () => {
    // Throttle refreshes while a big batch is indexing.
    if (Date.now() - lastRefresh > 400) {
      setLastRefresh(Date.now());
      status.reload();
    }
  });

  const act = (p: Promise<unknown>, ok?: string): void => {
    p.then(() => {
      if (ok) toast('success', ok);
      status.reload();
    }).catch((e: unknown) => toast('error', errorText(e)));
  };

  const test = (target: 'embedding' | 'llm'): void => {
    setTests((t) => ({ ...t, [target]: 'running' }));
    invoke('settings.testProvider', { target })
      .then((r) => setTests((t) => ({ ...t, [target]: r })))
      .catch((e: unknown) => setTests((t) => ({ ...t, [target]: { ok: false, message: errorText(e), latencyMs: 0 } })));
  };

  const s = status.data;
  return (
    <div className="h-full overflow-y-auto p-6">
      <div className="mx-auto max-w-6xl space-y-5">
        <div className="flex items-center gap-2">
          <h1 className="flex-1 text-xl font-bold">Indexing &amp; system health</h1>
          {s?.paused ? (
            <button type="button" className="btn" onClick={() => act(invoke('index.resume'), 'Indexing resumed')}>
              <Play size={14} /> Resume
            </button>
          ) : (
            <button type="button" className="btn" onClick={() => act(invoke('index.pause'), 'Indexing paused')}>
              <Pause size={14} /> Pause
            </button>
          )}
          <button type="button" className="btn" onClick={() => act(invoke('index.rebuild'), 'Full rebuild queued')} data-testid="rebuild">
            <RefreshCw size={14} /> Rebuild index
          </button>
        </div>
        {status.error && <ErrorNote message={status.error} />}
        {!s && !status.error && <Spinner label="Loading…" />}
        {s && (
          <>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4" data-testid="queue-counts">
              {(['pending', 'running', 'completed', 'failed'] as const).map((k) => (
                <div key={k} className="card">
                  <div className="label">{k}</div>
                  <div className={`text-2xl font-bold ${k === 'failed' && s.counts.failed > 0 ? 'text-red-600' : ''}`}>{s.counts[k]}</div>
                </div>
              ))}
            </div>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              {[
                ['Documents', s.metrics.documents],
                ['Chunks', s.metrics.chunks],
                ['Vectors', `${s.metrics.vectors}${s.metrics.vectorDimensions ? ` × ${s.metrics.vectorDimensions}d` : ''}`],
                ['Links / tags', `${s.metrics.links} / ${s.metrics.tags}`],
                ['Database size', formatBytes(s.metrics.dbBytes)],
                ['Watched folders', s.watcher.roots],
                ['By type', Object.entries(s.metrics.byType).map(([k, v]) => `${k} ${v}`).join(' · ') || '—'],
                ['Embedding', s.metrics.embeddingSignature ?? '—'],
              ].map(([label, value]) => (
                <div key={String(label)} className="card">
                  <div className="label">{label}</div>
                  <div className="truncate text-sm font-semibold" title={String(value)}>
                    {value}
                  </div>
                </div>
              ))}
            </div>
            {s.metrics.mismatchedVectors > 0 && <ErrorNote message={`${s.metrics.mismatchedVectors} vectors have a different dimension than the index; rebuild the index.`} />}

            <section className="card">
              <h2 className="mb-2 font-semibold">Providers</h2>
              <div className="grid gap-3 md:grid-cols-3">
                {(['embedding', 'llm'] as const).map((target) => {
                  const r = tests[target];
                  const p = settings?.[target];
                  return (
                    <div key={target} className="space-y-1.5">
                      <div className="text-sm">
                        <b>{target === 'embedding' ? 'Embeddings' : 'Chat model'}</b>: {p?.provider} · {target === 'embedding' ? p?.embeddingModel : p?.chatModel}
                      </div>
                      <button type="button" className="btn" onClick={() => test(target)} disabled={r === 'running'} data-testid={`test-${target}`}>
                        <PlugZap size={14} /> Test connection
                      </button>
                      {r === 'running' && <Spinner label="Testing…" />}
                      {r && r !== 'running' && (
                        <p className={`text-xs ${r.ok ? 'text-emerald-600' : 'text-red-600'}`}>
                          {r.ok ? '✓' : '✗'} {r.message} ({r.latencyMs} ms)
                        </p>
                      )}
                    </div>
                  );
                })}
                <div className="space-y-1.5">
                  <div className="text-sm">
                    <b>Ollama</b> (local models)
                  </div>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      setOllama('running');
                      invoke('providers.detectOllama', {})
                        .then(setOllama)
                        .catch((e: unknown) => setOllama({ running: false, models: [], baseUrl: '', error: errorText(e) }));
                    }}
                  >
                    <Server size={14} /> Detect Ollama
                  </button>
                  {ollama === 'running' && <Spinner />}
                  {ollama && ollama !== 'running' && (
                    <p className={`text-xs ${ollama.running ? 'text-emerald-600' : 'text-slate-500'}`}>
                      {ollama.running ? `Running at ${ollama.baseUrl}: ${ollama.models.join(', ') || 'no models pulled'}` : `Not reachable${ollama.error ? `: ${ollama.error}` : ''}`}
                    </p>
                  )}
                </div>
              </div>
            </section>

            {s.running.length > 0 && (
              <section className="card">
                <h2 className="mb-2 font-semibold">Running</h2>
                <ul className="space-y-1 text-sm">
                  {s.running.map((j) => (
                    <li key={j.id} className="flex items-center gap-2">
                      <Spinner /> {j.kind} <span className="truncate text-slate-500">{j.path}</span>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            <section className="card" data-testid="failed-jobs">
              <div className="mb-2 flex items-center">
                <h2 className="flex-1 font-semibold">Failed files ({s.failed.length})</h2>
                {s.failed.length > 0 && (
                  <button type="button" className="btn" onClick={() => act(invoke('index.retryFailed', {}), 'Retrying all failed files')}>
                    <RotateCcw size={14} /> Retry all
                  </button>
                )}
              </div>
              {s.failed.length === 0 ? (
                <p className="text-sm text-slate-500">No failures. 🎉</p>
              ) : (
                <table className="w-full text-left text-sm">
                  <thead className="text-xs text-slate-500">
                    <tr>
                      <th className="py-1">File</th>
                      <th>Error</th>
                      <th>Attempts</th>
                      <th>When</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {s.failed.map((j) => (
                      <tr key={j.id} className="border-t border-slate-100 align-top dark:border-slate-800">
                        <td className="py-1.5 pr-2 font-medium" title={j.path}>
                          {basename(j.path)}
                        </td>
                        <td className="selectable pr-2 text-red-600">{j.lastError}</td>
                        <td>
                          {j.attempts}/{j.maxAttempts}
                        </td>
                        <td className="whitespace-nowrap text-slate-500">{relativeTime(j.updatedAt)}</td>
                        <td>
                          <button type="button" className="btn px-2 py-1 text-xs" onClick={() => act(invoke('index.retryFailed', { jobId: j.id }), 'Retry queued')}>
                            Retry
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </section>

            <section className="card">
              <h2 className="mb-2 font-semibold">Recent activity</h2>
              <ul className="space-y-0.5 text-xs">
                {s.recent.map((j) => (
                  <li key={j.id} className="flex gap-2">
                    <span className={`w-20 ${j.status === 'failed' ? 'text-red-600' : j.status === 'completed' ? 'text-emerald-600' : 'text-slate-500'}`}>{j.status}</span>
                    <span className="w-14 text-slate-400">{j.kind}</span>
                    <span className="flex-1 truncate">{j.path}</span>
                    <span className="text-slate-400">{relativeTime(j.updatedAt)}</span>
                  </li>
                ))}
              </ul>
            </section>
          </>
        )}
      </div>
    </div>
  );
}
