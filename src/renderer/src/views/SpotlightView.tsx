import { Bot, Brain, Globe, NotebookPen, Search } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { SearchResultDto } from '../../../shared/schemas';
import { FileTypeBadge, Kbd, Snippet } from '../components/common';
import { errorText, invoke, useEvent } from '../lib/api';
import { routes } from '../lib/router';

type Mode = 'search' | 'capture' | 'ask' | 'clip';
const MODES: { id: Mode; label: string; icon: typeof Search }[] = [
  { id: 'search', label: 'Search', icon: Search },
  { id: 'capture', label: 'Capture', icon: NotebookPen },
  { id: 'ask', label: 'Ask AI', icon: Bot },
  { id: 'clip', label: 'Clip URL', icon: Globe },
];

/** Global spotlight overlay (Ctrl+Shift+Space): quick search, quick capture, ask AI, clip URL. */
export function SpotlightView() {
  const [mode, setMode] = useState<Mode>('search');
  const [text, setText] = useState('');
  const [results, setResults] = useState<SearchResultDto[]>([]);
  const [active, setActive] = useState(0);
  const [status, setStatus] = useState<{ kind: 'ok' | 'error'; message: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  const reset = (): void => {
    setText('');
    setResults([]);
    setStatus(null);
    setActive(0);
    setTimeout(() => inputRef.current?.focus(), 0);
  };
  useEvent('nav.navigate', reset);
  useEffect(() => {
    inputRef.current?.focus();
    const onFocus = (): void => inputRef.current?.focus();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, []);

  useEffect(() => {
    if (mode !== 'search' || text.trim().length < 2) {
      setResults([]);
      return;
    }
    let cancelled = false;
    const t = setTimeout(() => {
      invoke('search.query', { query: text, mode: 'hybrid', limit: 7, prefix: true })
        .then((r) => !cancelled && (setResults(r.results), setActive(0)))
        .catch(() => !cancelled && setResults([]));
    }, 90);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [text, mode]);

  const hide = (): void => void invoke('window.spotlight', { action: 'hide' });
  const openMain = (route: string): void => void invoke('window.spotlight', { action: 'openMain', route });

  const submit = async (): Promise<void> => {
    const value = text.trim();
    if (!value && mode !== 'search') return;
    setBusy(true);
    setStatus(null);
    try {
      if (mode === 'search') {
        const r = results[active];
        if (r) openMain(routes.note(r.docId, r.chunkId));
        else if (value) openMain(routes.search(value));
      } else if (mode === 'capture') {
        const doc = await invoke('capture.quick', { text: value });
        setStatus({ kind: 'ok', message: `Saved “${doc.title}” to your Inbox` });
        setText('');
      } else if (mode === 'ask') {
        openMain(routes.chat(undefined, value));
      } else {
        const doc = await invoke('clip.url', { url: value });
        setStatus({ kind: 'ok', message: `Clipped “${doc.title}”` });
        setText('');
      }
    } catch (err) {
      setStatus({ kind: 'error', message: errorText(err) });
    } finally {
      setBusy(false);
    }
  };

  const onKeyDown = (e: React.KeyboardEvent): void => {
    if (e.key === 'Escape') {
      e.preventDefault();
      hide();
    } else if (e.key === 'Tab') {
      e.preventDefault();
      const i = MODES.findIndex((m) => m.id === mode);
      setMode(MODES[(i + (e.shiftKey ? MODES.length - 1 : 1)) % MODES.length]?.id ?? 'search');
    } else if (e.key === 'ArrowDown' && mode === 'search') {
      e.preventDefault();
      setActive((a) => Math.min(results.length - 1, a + 1));
    } else if (e.key === 'ArrowUp' && mode === 'search') {
      e.preventDefault();
      setActive((a) => Math.max(0, a - 1));
    } else if (e.key === 'Enter' && (mode !== 'capture' || e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      void submit();
    }
  };

  return (
    <div className="flex h-screen flex-col overflow-hidden rounded-xl border border-slate-300 bg-white dark:border-slate-700 dark:bg-slate-900" data-testid="spotlight">
      <div className="flex items-center gap-1 border-b border-slate-200 px-3 pt-2 dark:border-slate-800">
        <Brain size={16} className="mr-1 text-brand-500" />
        {MODES.map((m) => (
          <button key={m.id} type="button" onClick={() => setMode(m.id)} className={`flex items-center gap-1 rounded-t-md px-2.5 py-1.5 text-xs font-medium ${mode === m.id ? 'bg-brand-600 text-white' : 'text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800'}`}>
            <m.icon size={13} /> {m.label}
          </button>
        ))}
        <span className="ml-auto text-[11px] text-slate-400">
          <Kbd>Tab</Kbd> mode · <Kbd>Esc</Kbd> close
        </span>
      </div>
      <textarea
        ref={inputRef}
        rows={mode === 'capture' ? 5 : 1}
        className="resize-none bg-transparent px-4 py-3 text-lg outline-none placeholder:text-slate-400"
        placeholder={{ search: 'Search your second brain…', capture: 'Write a quick note… (Ctrl+Enter to save to Inbox)', ask: 'Ask a question about your notes…', clip: 'Paste a URL to clip…' }[mode]}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={onKeyDown}
        aria-label="Spotlight input"
      />
      {status && <div className={`px-4 pb-2 text-sm ${status.kind === 'ok' ? 'text-emerald-600' : 'text-red-600'}`}>{status.message}</div>}
      {busy && <div className="px-4 pb-2 text-sm text-slate-500">Working…</div>}
      {mode === 'search' && (
        <ul className="min-h-0 flex-1 overflow-y-auto border-t border-slate-200 py-1 dark:border-slate-800">
          {results.map((r, i) => (
            <li key={r.chunkId}>
              <button type="button" onMouseMove={() => setActive(i)} onClick={() => openMain(routes.note(r.docId, r.chunkId))} className={`flex w-full flex-col gap-0.5 px-4 py-2 text-left ${i === active ? 'bg-brand-50 dark:bg-brand-500/15' : ''}`}>
                <span className="flex items-center gap-2 text-sm font-medium">
                  <FileTypeBadge type={r.fileType} /> {r.title} <span className="truncate text-xs font-normal text-slate-400">{r.headingPath}</span>
                </span>
                <Snippet parts={r.snippet} className="line-clamp-1 text-xs" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
