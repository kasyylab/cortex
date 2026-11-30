import { Brain, FolderPlus, Sparkles } from 'lucide-react';
import { useState } from 'react';
import { ErrorNote } from '../components/common';
import { errorText, invoke } from '../lib/api';
import { navigate, routes } from '../lib/router';
import { useAppStore } from '../lib/store';

/** First-run onboarding with 1-click sample vault. */
export function OnboardingView({ onDone }: { onDone: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const toast = useAppStore((s) => s.toast);

  const finish = async (to: string): Promise<void> => {
    await invoke('app.completeOnboarding');
    onDone();
    navigate(to);
  };

  const loadSample = (): void => {
    setBusy('sample');
    setError(null);
    invoke('vault.loadSample')
      .then(async (root) => {
        toast('success', `Sample vault loaded — indexing ${root.path}`);
        await finish(routes.search('forgetting curve'));
      })
      .catch((e: unknown) => setError(errorText(e)))
      .finally(() => setBusy(null));
  };

  const addFolder = (): void => {
    setBusy('folder');
    setError(null);
    invoke('roots.add', {})
      .then(async (root) => {
        if (!root) return;
        toast('success', `Watching ${root.path}`);
        await finish('/notes');
      })
      .catch((e: unknown) => setError(errorText(e)))
      .finally(() => setBusy(null));
  };

  return (
    <div className="flex h-full items-center justify-center bg-gradient-to-br from-brand-50 to-white p-8 dark:from-slate-950 dark:to-[#0b0f17]" data-testid="onboarding">
      <div className="w-full max-w-2xl space-y-6 rounded-2xl border border-slate-200 bg-white p-10 shadow-xl dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center gap-3">
          <Brain size={36} className="text-brand-500" />
          <div>
            <h1 className="text-2xl font-bold">Welcome to Cortex</h1>
            <p className="text-slate-500">Your local-first second brain. Nothing leaves this computer unless you choose a cloud model.</p>
          </div>
        </div>
        <ul className="grid grid-cols-2 gap-3 text-sm text-slate-600 dark:text-slate-300">
          <li>🔎 Hybrid search: BM25 + semantic vectors fused with RRF</li>
          <li>💬 Grounded chat with clickable citations</li>
          <li>📝 Markdown editor with [[wikilinks]] and backlinks</li>
          <li>🕸️ Interactive knowledge graph</li>
          <li>📄 PDF, DOCX, code, and web clippings</li>
          <li>📊 Retrieval evaluation lab</li>
        </ul>
        {error && <ErrorNote message={error} />}
        <div className="flex flex-wrap gap-3">
          <button type="button" className="btn btn-primary px-4 py-2.5 text-base" onClick={loadSample} disabled={busy !== null} data-testid="load-sample">
            <Sparkles size={18} /> {busy === 'sample' ? 'Loading…' : 'Load Sample Vault'}
          </button>
          <button type="button" className="btn px-4 py-2.5 text-base" onClick={addFolder} disabled={busy !== null}>
            <FolderPlus size={18} /> {busy === 'folder' ? 'Choosing…' : 'Add my notes folder…'}
          </button>
          <button type="button" className="btn btn-ghost px-4 py-2.5 text-base" onClick={() => void finish(routes.search())} disabled={busy !== null}>
            Skip
          </button>
        </div>
        <p className="text-xs text-slate-400">The demo uses built-in offline models. Connect Ollama or an OpenAI-compatible API in Settings for real embeddings and generation.</p>
      </div>
    </div>
  );
}
