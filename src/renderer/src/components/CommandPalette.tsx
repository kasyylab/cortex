import { Activity, Bot, Compass, FileText, FlaskConical, Globe, Network, NotebookPen, Search, Settings, SunMoon, type LucideIcon } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { DocSummary, SearchResultDto } from '../../../shared/schemas';
import { errorText, invoke } from '../lib/api';
import { navigate, routes } from '../lib/router';
import { useAppStore } from '../lib/store';
import { FileTypeBadge, Kbd, Snippet } from './common';

export interface PaletteItem {
  id: string;
  group: 'Actions' | 'Notes' | 'Search results';
  title: string;
  subtitle?: string;
  icon?: LucideIcon;
  badge?: string;
  run: () => void | Promise<void>;
}

function isUrl(text: string): boolean {
  return /^https?:\/\/\S+$/i.test(text.trim());
}

/** Ctrl/Cmd+K: instant hybrid search, jump to note, create note, clip URL, ask AI, navigate. */
export function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [query, setQuery] = useState('');
  const [notes, setNotes] = useState<DocSummary[]>([]);
  const [hits, setHits] = useState<SearchResultDto[]>([]);
  const [active, setActive] = useState(0);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLUListElement | null>(null);
  const toast = useAppStore((s) => s.toast);

  useEffect(() => {
    if (open) {
      setQuery('');
      setActive(0);
      setTimeout(() => inputRef.current?.focus(), 0);
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const q = query.trim();
    let cancelled = false;
    const timer = setTimeout(() => {
      invoke('docs.list', { query: q || undefined, limit: q ? 8 : 6 })
        .then((d) => !cancelled && setNotes(d))
        .catch(() => !cancelled && setNotes([]));
      if (q.length >= 2 && !isUrl(q)) {
        invoke('search.query', { query: q, mode: 'hybrid', limit: 6, prefix: true })
          .then((r) => !cancelled && setHits(r.results))
          .catch(() => !cancelled && setHits([]));
      } else setHits([]);
    }, 90);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, open]);

  const items = useMemo((): PaletteItem[] => {
    const q = query.trim();
    const close = (fn: () => void | Promise<void>) => async () => {
      onClose();
      await fn();
    };
    const actions: PaletteItem[] = [];
    if (isUrl(q)) {
      actions.push({
        id: 'clip',
        group: 'Actions',
        title: `Clip web page: ${q}`,
        icon: Globe,
        run: async () => {
          setBusy(true);
          try {
            const doc = await invoke('clip.url', { url: q });
            onClose();
            toast('success', `Clipped “${doc.title}” into your Inbox`);
            navigate(routes.note(doc.id));
          } catch (err) {
            toast('error', errorText(err));
          } finally {
            setBusy(false);
          }
        },
      });
    }
    if (q && !isUrl(q)) {
      actions.push({ id: 'ask', group: 'Actions', title: `Ask AI: “${q}”`, icon: Bot, run: close(() => navigate(routes.chat(undefined, q))) });
      actions.push({ id: 'search', group: 'Actions', title: `Search everything for “${q}”`, icon: Search, run: close(() => navigate(routes.search(q))) });
      actions.push({
        id: 'new',
        group: 'Actions',
        title: `Create note “${q}”`,
        icon: NotebookPen,
        run: close(async () => {
          try {
            const doc = await invoke('docs.create', { title: q });
            navigate(routes.note(doc.id));
          } catch (err) {
            toast('error', errorText(err));
          }
        }),
      });
    }
    const nav: [string, string, LucideIcon, string][] = [
      ['go-search', 'Go to Search', Search, routes.search()],
      ['go-notes', 'Go to Notes', FileText, '/notes'],
      ['go-chat', 'Go to Chat', Bot, routes.chat()],
      ['go-graph', 'Open Knowledge Graph', Network, routes.graph()],
      ['go-health', 'Indexing & Health', Activity, routes.health()],
      ['go-eval', 'Retrieval Evaluation Lab', FlaskConical, routes.eval()],
      ['go-settings', 'Settings', Settings, routes.settings()],
    ];
    for (const [id, title, icon, route] of nav) {
      if (!q || title.toLowerCase().includes(q.toLowerCase())) actions.push({ id, group: 'Actions', title, icon, run: close(() => navigate(route)) });
    }
    if (!q || 'toggle theme dark light'.includes(q.toLowerCase())) {
      actions.push({
        id: 'theme',
        group: 'Actions',
        title: 'Toggle dark / light theme',
        icon: SunMoon,
        run: close(() => invoke('theme.set', { source: document.documentElement.classList.contains('dark') ? 'light' : 'dark' })),
      });
    }
    if (!q) actions.push({ id: 'new-untitled', group: 'Actions', title: 'Create a new note', icon: NotebookPen, run: close(async () => navigate(routes.note((await invoke('docs.create', { title: `Untitled ${new Date().toISOString().slice(0, 10)}` })).id))) });
    const noteItems = notes.map((d): PaletteItem => ({ id: `note-${d.id}`, group: 'Notes', title: d.title, subtitle: d.relPath, icon: Compass, badge: d.fileType, run: close(() => navigate(routes.note(d.id))) }));
    const hitItems = hits.map((h): PaletteItem => ({ id: `hit-${h.chunkId}`, group: 'Search results', title: h.title, subtitle: h.headingPath, badge: h.fileType, run: close(() => navigate(routes.note(h.docId, h.chunkId))) }));
    return [...actions.slice(0, q ? 6 : 12), ...noteItems, ...hitItems];
  }, [query, notes, hits, onClose, toast]);

  useEffect(() => {
    setActive((a) => Math.min(a, Math.max(0, items.length - 1)));
  }, [items.length]);

  useEffect(() => {
    listRef.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  if (!open) return null;

  const onKeyDown = (e: React.KeyboardEvent): void => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((a) => Math.min(items.length - 1, a + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((a) => Math.max(0, a - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      void items[active]?.run();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    }
  };

  let lastGroup = '';
  return (
    <div className="fixed inset-0 z-40 flex items-start justify-center bg-slate-900/40 pt-[12vh] backdrop-blur-sm" onMouseDown={onClose} data-testid="command-palette-backdrop">
      <div role="dialog" aria-modal="true" aria-label="Command palette" className="w-[680px] max-w-[92vw] overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-900" onMouseDown={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-2 border-b border-slate-200 px-4 dark:border-slate-800">
          <Search size={18} className="text-slate-400" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
            onKeyDown={onKeyDown}
            placeholder="Search notes, ask AI, paste a URL to clip, or type a command…"
            className="h-14 flex-1 bg-transparent text-base outline-none placeholder:text-slate-400"
            aria-label="Command palette input"
            role="combobox"
            aria-expanded="true"
            aria-controls="palette-list"
            aria-activedescendant={items[active] ? `palette-${items[active].id}` : undefined}
          />
          {busy && <span className="text-xs text-slate-400">Working…</span>}
          <Kbd>Esc</Kbd>
        </div>
        <ul id="palette-list" ref={listRef} role="listbox" className="max-h-[52vh] overflow-y-auto py-2">
          {items.length === 0 && <li className="px-4 py-6 text-center text-sm text-slate-500">No matches</li>}
          {items.map((item, i) => {
            const header = item.group !== lastGroup ? item.group : null;
            lastGroup = item.group;
            const Icon = item.icon;
            const hit = item.group === 'Search results' ? hits.find((h) => `hit-${h.chunkId}` === item.id) : undefined;
            return (
              <li key={item.id} role="presentation">
                {header && <div className="px-4 pt-2 pb-1 text-[11px] font-semibold tracking-wide text-slate-400 uppercase">{header}</div>}
                <div
                  id={`palette-${item.id}`}
                  role="option"
                  aria-selected={i === active}
                  data-index={i}
                  className={`mx-2 flex cursor-pointer items-start gap-3 rounded-md px-3 py-2 ${i === active ? 'bg-brand-50 dark:bg-brand-500/15' : ''}`}
                  onMouseMove={() => setActive(i)}
                  onClick={() => void item.run()}
                >
                  {Icon ? <Icon size={16} className="mt-0.5 text-slate-400" /> : <FileText size={16} className="mt-0.5 text-slate-400" />}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-sm font-medium">{item.title}</span>
                      {item.badge && <FileTypeBadge type={item.badge} />}
                    </div>
                    {item.subtitle && <div className="truncate text-xs text-slate-500">{item.subtitle}</div>}
                    {hit && <Snippet parts={hit.snippet} className="line-clamp-2 text-xs" />}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
        <div className="flex gap-3 border-t border-slate-200 px-4 py-2 text-[11px] text-slate-400 dark:border-slate-800">
          <span>
            <Kbd>↑</Kbd> <Kbd>↓</Kbd> navigate
          </span>
          <span>
            <Kbd>Enter</Kbd> run
          </span>
          <span className="ml-auto">Hybrid search (BM25 + vectors, RRF)</span>
        </div>
      </div>
    </div>
  );
}
