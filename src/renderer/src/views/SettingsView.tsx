import { FolderPlus, KeyRound, Server, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { PublicSettings, SettingsPatch } from '../../../shared/schemas';
import { ErrorNote, Spinner } from '../components/common';
import { errorText, invoke, useIpc } from '../lib/api';
import { useAppStore } from '../lib/store';

type ProviderKey = 'embedding' | 'llm';
type Provider = PublicSettings['llm'];

const DEFAULT_MODELS: Record<'ollama' | 'openai', { embedding: string; chat: string }> = {
  ollama: { embedding: 'nomic-embed-text', chat: 'qwen2.5:7b' },
  openai: { embedding: 'text-embedding-3-small', chat: 'gpt-4o-mini' },
};

/** Settings: providers (keys encrypted with safeStorage), retrieval tuning, folders, desktop. */
export function SettingsView() {
  const settings = useAppStore((s) => s.settings);
  const setSettings = useAppStore((s) => s.setSettings);
  const toast = useAppStore((s) => s.toast);
  const [draft, setDraft] = useState<PublicSettings | null>(settings);
  const [keys, setKeys] = useState<Record<ProviderKey, string>>({ embedding: '', llm: '' });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ollamaModels, setOllamaModels] = useState<string[] | null>(null);
  const roots = useIpc('roots.list', undefined);
  const info = useAppStore((s) => s.info);

  useEffect(() => {
    if (settings && !draft) setDraft(settings);
  }, [settings, draft]);

  if (!draft || !settings) return <div className="p-6">{<Spinner label="Loading settings…" />}</div>;

  const setProvider = (k: ProviderKey, patch: Partial<Provider>): void => {
    const cur = draft[k];
    const next = { ...cur, ...patch };
    if (patch.provider && patch.provider !== 'mock' && patch.provider !== cur.provider) {
      const defaults = DEFAULT_MODELS[patch.provider];
      const others = Object.values(DEFAULT_MODELS);
      // Only the model this section uses is swapped to the new provider's default.
      if (k === 'embedding' && others.some((d) => d.embedding === cur.embeddingModel)) next.embeddingModel = defaults.embedding;
      if (k === 'llm' && others.some((d) => d.chat === cur.chatModel)) next.chatModel = defaults.chat;
    }
    setDraft({ ...draft, [k]: next });
  };

  const buildPatch = (): SettingsPatch => {
    const patch: SettingsPatch = {};
    for (const k of ['embedding', 'llm'] as const) {
      const a = settings[k];
      const b = draft[k];
      const p: NonNullable<SettingsPatch['llm']> = {};
      if (a.provider !== b.provider) p.provider = b.provider;
      if (a.ollamaBaseUrl !== b.ollamaBaseUrl) p.ollamaBaseUrl = b.ollamaBaseUrl;
      if (a.openaiBaseUrl !== b.openaiBaseUrl) p.openaiBaseUrl = b.openaiBaseUrl;
      if (a.embeddingModel !== b.embeddingModel) p.embeddingModel = b.embeddingModel;
      if (a.chatModel !== b.chatModel) p.chatModel = b.chatModel;
      if (keys[k]) p.apiKey = keys[k];
      if (Object.keys(p).length) patch[k] = p;
    }
    const diff = <T extends object>(a: T, b: T): Partial<T> | undefined => {
      const out: Partial<T> = {};
      for (const key of Object.keys(b) as (keyof T)[]) if (a[key] !== b[key]) out[key] = b[key];
      return Object.keys(out).length ? out : undefined;
    };
    const chunking = diff(settings.chunking, draft.chunking);
    if (chunking) patch.chunking = chunking;
    const rrf = diff(settings.rrf, draft.rrf);
    if (rrf) patch.rrf = rrf;
    const search = diff(settings.search, draft.search);
    if (search) patch.search = search;
    const chat = diff(settings.chat, draft.chat);
    if (chat) patch.chat = chat;
    const editor = diff(settings.editor, draft.editor);
    if (editor) patch.editor = editor;
    const graph = diff(settings.graph, draft.graph);
    if (graph) patch.graph = graph;
    const queue = diff(settings.queue, draft.queue);
    if (queue) patch.queue = queue;
    if (draft.shortcut !== settings.shortcut) patch.shortcut = draft.shortcut;
    if (draft.theme !== settings.theme) patch.theme = draft.theme;
    if (draft.closeToTray !== settings.closeToTray) patch.closeToTray = draft.closeToTray;
    return patch;
  };

  const patch = buildPatch();
  const dirty = Object.keys(patch).length > 0;
  const rebuild = Boolean(patch.chunking || patch.embedding?.provider || patch.embedding?.embeddingModel || (draft.embedding.provider === 'ollama' && patch.embedding?.ollamaBaseUrl) || (draft.embedding.provider === 'openai' && patch.embedding?.openaiBaseUrl));

  const save = (): void => {
    setSaving(true);
    setError(null);
    invoke('settings.update', patch)
      .then((s) => {
        setSettings(s);
        setDraft(s);
        setKeys({ embedding: '', llm: '' });
        toast('success', rebuild ? 'Settings saved — re-indexing with the new configuration' : 'Settings saved');
        if (s.shortcutError) toast('error', s.shortcutError);
      })
      .catch((e: unknown) => setError(errorText(e)))
      .finally(() => setSaving(false));
  };

  const removeKey = (k: ProviderKey): void => {
    invoke('settings.update', { [k]: { apiKey: '' } })
      .then((s) => {
        setSettings(s);
        setDraft({ ...draft, [k]: s[k] });
        toast('success', 'API key removed');
      })
      .catch((e: unknown) => toast('error', errorText(e)));
  };

  const num = (v: string): number => (v === '' ? 0 : Number(v));

  const providerSection = (k: ProviderKey, title: string) => {
    const p = draft[k];
    return (
      <section className="card space-y-3" data-testid={`provider-${k}`}>
        <h2 className="font-semibold">{title}</h2>
        <label className="block">
          <span className="label">Provider</span>
          <select className="input" value={p.provider} onChange={(e) => setProvider(k, { provider: e.target.value as Provider['provider'] })} aria-label={`${title} provider`}>
            <option value="mock">Built-in demo (offline, deterministic)</option>
            <option value="ollama">Ollama (local)</option>
            <option value="openai">OpenAI-compatible API (OpenAI, OpenRouter, Gemini, Groq, LM Studio)</option>
          </select>
        </label>
        {p.provider === 'ollama' && (
          <div className="flex items-end gap-2">
            <label className="flex-1">
              <span className="label">Ollama URL</span>
              <input className="input" value={p.ollamaBaseUrl} onChange={(e) => setProvider(k, { ollamaBaseUrl: e.target.value })} />
            </label>
            <button
              type="button"
              className="btn"
              onClick={() =>
                invoke('providers.detectOllama', { baseUrl: p.ollamaBaseUrl })
                  .then((d) => {
                    setOllamaModels(d.running ? d.models : []);
                    toast(d.running ? 'success' : 'error', d.running ? `Ollama is running (${d.models.length} models)` : `Ollama not reachable: ${d.error ?? ''}`);
                  })
                  .catch((e: unknown) => toast('error', errorText(e)))
              }
            >
              <Server size={14} /> Detect
            </button>
          </div>
        )}
        {p.provider === 'openai' && (
          <>
            <label className="block">
              <span className="label">Base URL</span>
              <input className="input" value={p.openaiBaseUrl} onChange={(e) => setProvider(k, { openaiBaseUrl: e.target.value })} placeholder="https://api.openai.com/v1" />
            </label>
            <label className="block">
              <span className="label">
                <KeyRound size={11} className="inline" /> API key {p.hasApiKey && <span className="normal-case">(stored: {p.apiKeyMasked})</span>}
              </span>
              <div className="flex gap-2">
                <input className="input" type="password" autoComplete="off" value={keys[k]} placeholder={p.hasApiKey ? 'Leave empty to keep the stored key' : 'sk-…'} onChange={(e) => setKeys({ ...keys, [k]: e.target.value })} aria-label={`${title} API key`} />
                {p.hasApiKey && (
                  <button type="button" className="btn btn-danger" onClick={() => removeKey(k)}>
                    Remove
                  </button>
                )}
              </div>
              {!draft.secretStorage.available && <p className="mt-1 text-xs text-amber-600">OS secure storage is unavailable ({draft.secretStorage.backend}); keys cannot be saved.</p>}
            </label>
          </>
        )}
        {p.provider !== 'mock' && (
          <label className="block">
            <span className="label">{k === 'embedding' ? 'Embedding model' : 'Chat model'}</span>
            <input
              className="input"
              list={p.provider === 'ollama' ? `ollama-models-${k}` : undefined}
              value={k === 'embedding' ? p.embeddingModel : p.chatModel}
              onChange={(e) => setProvider(k, k === 'embedding' ? { embeddingModel: e.target.value } : { chatModel: e.target.value })}
              aria-label={`${title} model`}
            />
            {ollamaModels && (
              <datalist id={`ollama-models-${k}`}>
                {ollamaModels.map((m) => (
                  <option key={m} value={m} />
                ))}
              </datalist>
            )}
          </label>
        )}
        {p.provider === 'mock' && <p className="text-xs text-slate-500">{k === 'embedding' ? 'Hashed word/trigram vectors (512-d). Good for trying Cortex offline; use Ollama or an API for real semantic search.' : 'Extractive answers built from your notes with citations. No model download or API key needed.'}</p>}
      </section>
    );
  };

  return (
    <div className="h-full overflow-y-auto p-6">
      <div className="mx-auto max-w-4xl space-y-5 pb-24">
        <h1 className="text-xl font-bold">Settings</h1>
        {error && <ErrorNote message={error} />}
        <div className="grid gap-4 md:grid-cols-2">
          {providerSection('embedding', 'Embeddings')}
          {providerSection('llm', 'Chat model')}
        </div>

        <section className="card space-y-3">
          <h2 className="font-semibold">Retrieval</h2>
          <div className="grid gap-3 md:grid-cols-3">
            <label>
              <span className="label">RRF k</span>
              <input type="number" className="input" min={1} max={1000} value={draft.rrf.k} onChange={(e) => setDraft({ ...draft, rrf: { ...draft.rrf, k: num(e.target.value) } })} />
            </label>
            <label>
              <span className="label">Lexical weight: {draft.rrf.lexical.toFixed(1)}</span>
              <input type="range" className="w-full" min={0} max={3} step={0.1} value={draft.rrf.lexical} onChange={(e) => setDraft({ ...draft, rrf: { ...draft.rrf, lexical: Number(e.target.value) } })} aria-label="Lexical weight" />
            </label>
            <label>
              <span className="label">Vector weight: {draft.rrf.vector.toFixed(1)}</span>
              <input type="range" className="w-full" min={0} max={3} step={0.1} value={draft.rrf.vector} onChange={(e) => setDraft({ ...draft, rrf: { ...draft.rrf, vector: Number(e.target.value) } })} aria-label="Vector weight" />
            </label>
            <label>
              <span className="label">Candidates per retriever</span>
              <input type="number" className="input" min={5} max={500} value={draft.search.candidatePool} onChange={(e) => setDraft({ ...draft, search: { ...draft.search, candidatePool: num(e.target.value) } })} />
            </label>
            <label>
              <span className="label">Chunks given to chat</span>
              <input type="number" className="input" min={1} max={20} value={draft.search.chatTopK} onChange={(e) => setDraft({ ...draft, search: { ...draft.search, chatTopK: num(e.target.value) } })} />
            </label>
            <label>
              <span className="label">Max chunks per document in chat</span>
              <input type="number" className="input" min={1} max={20} value={draft.chat.maxChunksPerDoc} onChange={(e) => setDraft({ ...draft, chat: { ...draft.chat, maxChunksPerDoc: num(e.target.value) } })} aria-label="Max chunks per document" />
            </label>
            <label>
              <span className="label">Graph similarity threshold</span>
              <input type="number" className="input" step={0.05} min={0} max={1} value={draft.graph.semanticThreshold} onChange={(e) => setDraft({ ...draft, graph: { ...draft.graph, semanticThreshold: num(e.target.value) } })} />
            </label>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={draft.chat.strictDefault} onChange={(e) => setDraft({ ...draft, chat: { ...draft.chat, strictDefault: e.target.checked } })} /> Strict grounding by default
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={draft.chat.queryRewrite} onChange={(e) => setDraft({ ...draft, chat: { ...draft.chat, queryRewrite: e.target.checked } })} /> Rewrite follow-up questions into standalone search queries
          </label>
        </section>

        <section className="card space-y-3" data-testid="editor-settings">
          <h2 className="font-semibold">Editor</h2>
          <div className="flex flex-wrap items-center gap-4">
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={draft.editor.autoSave} onChange={(e) => setDraft({ ...draft, editor: { ...draft.editor, autoSave: e.target.checked } })} aria-label="Auto-save" /> Auto-save notes while typing
            </label>
            <label className="flex items-center gap-2 text-sm">
              after
              <input
                type="number"
                className="input w-24"
                min={0.3}
                max={60}
                step={0.1}
                disabled={!draft.editor.autoSave}
                value={draft.editor.autoSaveDelayMs / 1000}
                onChange={(e) => setDraft({ ...draft, editor: { ...draft.editor, autoSaveDelayMs: Math.round(num(e.target.value) * 1000) } })}
                aria-label="Auto-save delay in seconds"
              />
              seconds without typing
            </label>
          </div>
          <p className="text-xs text-slate-500">With auto-save off, Cortex asks before you leave a note with unsaved changes.</p>
        </section>

        <section className="card space-y-3">
          <h2 className="font-semibold">Chunking &amp; indexing</h2>
          <div className="grid gap-3 md:grid-cols-5">
            <label>
              <span className="label">Max chars / chunk</span>
              <input type="number" className="input" min={200} max={8000} value={draft.chunking.maxChars} onChange={(e) => setDraft({ ...draft, chunking: { ...draft.chunking, maxChars: num(e.target.value) } })} />
            </label>
            <label>
              <span className="label">Code lines / chunk</span>
              <input type="number" className="input" min={5} max={400} value={draft.chunking.codeMaxLines} onChange={(e) => setDraft({ ...draft, chunking: { ...draft.chunking, codeMaxLines: num(e.target.value) } })} />
            </label>
            <label>
              <span className="label">Code overlap</span>
              <input type="number" className="input" min={0} max={100} value={draft.chunking.codeOverlapLines} onChange={(e) => setDraft({ ...draft, chunking: { ...draft.chunking, codeOverlapLines: num(e.target.value) } })} />
            </label>
            <label>
              <span className="label">Parallel jobs</span>
              <input type="number" className="input" min={1} max={8} value={draft.queue.concurrency} onChange={(e) => setDraft({ ...draft, queue: { ...draft.queue, concurrency: num(e.target.value) } })} />
            </label>
            <label>
              <span className="label">Max attempts</span>
              <input type="number" className="input" min={1} max={10} value={draft.queue.maxAttempts} onChange={(e) => setDraft({ ...draft, queue: { ...draft.queue, maxAttempts: num(e.target.value) } })} />
            </label>
          </div>
        </section>

        <section className="card space-y-3" data-testid="watched-folders">
          <div className="flex items-center">
            <h2 className="flex-1 font-semibold">Watched folders</h2>
            <button
              type="button"
              className="btn"
              onClick={() =>
                invoke('roots.add', {})
                  .then((r) => {
                    if (r) toast('success', `Watching ${r.path}`);
                    roots.reload();
                  })
                  .catch((e: unknown) => toast('error', errorText(e)))
              }
            >
              <FolderPlus size={14} /> Add folder…
            </button>
          </div>
          <ul className="divide-y divide-slate-100 text-sm dark:divide-slate-800">
            {roots.data?.map((r) => (
              <li key={r.id} className="flex items-center gap-2 py-2">
                <div className="min-w-0 flex-1">
                  <div className="font-medium">
                    {r.label} <span className="chip">{r.kind}</span>
                  </div>
                  <div className="truncate text-xs text-slate-500">
                    {r.path} · {r.documentCount} documents
                  </div>
                </div>
                {r.kind !== 'inbox' && (
                  <button
                    type="button"
                    className="btn btn-danger px-2 py-1 text-xs"
                    onClick={() =>
                      invoke('roots.remove', { id: r.id })
                        .then(() => {
                          toast('success', `Stopped watching ${r.label}; its index entries were removed`);
                          roots.reload();
                        })
                        .catch((e: unknown) => toast('error', errorText(e)))
                    }
                  >
                    <Trash2 size={12} /> Remove
                  </button>
                )}
              </li>
            ))}
          </ul>
          <p className="text-xs text-slate-500">Cortex never writes into watched folders except when you save, create, or clip notes. Its database and logs live in {info?.userDataPath}.</p>
        </section>

        <section className="card space-y-3">
          <h2 className="font-semibold">Desktop</h2>
          <div className="grid gap-3 md:grid-cols-2">
            <label>
              <span className="label">Global quick search shortcut</span>
              <input className="input font-mono" value={draft.shortcut} onChange={(e) => setDraft({ ...draft, shortcut: e.target.value.replace(/\s+/g, '') })} aria-label="Global shortcut" />
              {settings.shortcutError && <span className="mt-1 block text-xs text-red-600">{settings.shortcutError}</span>}
              <span className="mt-1 block text-xs text-slate-500">Electron accelerator, e.g. CommandOrControl+Shift+Space or Alt+Space.</span>
            </label>
            <label>
              <span className="label">Theme</span>
              <select className="input" value={draft.theme} onChange={(e) => setDraft({ ...draft, theme: e.target.value as PublicSettings['theme'] })} aria-label="Theme">
                <option value="system">Follow system</option>
                <option value="light">Light</option>
                <option value="dark">Dark</option>
              </select>
            </label>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={draft.closeToTray} onChange={(e) => setDraft({ ...draft, closeToTray: e.target.checked })} /> Keep running in the system tray when the window is closed
          </label>
        </section>

        <div className="fixed right-0 bottom-0 left-52 flex items-center justify-end gap-3 border-t border-slate-200 bg-white/95 px-6 py-3 backdrop-blur dark:border-slate-800 dark:bg-slate-950/95">
          {rebuild && <span className="text-xs text-amber-600">Saving re-chunks and re-embeds every document.</span>}
          <button type="button" className="btn" disabled={!dirty || saving} onClick={() => setDraft(settings)}>
            Discard
          </button>
          <button type="button" className="btn btn-primary" disabled={!dirty || saving} onClick={save} data-testid="save-settings">
            {saving ? 'Saving…' : 'Save changes'}
          </button>
        </div>
      </div>
    </div>
  );
}
