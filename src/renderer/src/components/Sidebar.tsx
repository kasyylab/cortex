import { Activity, Bot, Brain, FileText, FlaskConical, Network, Pause, Search, Settings } from 'lucide-react';
import { navigate, routes, type Route } from '../lib/router';
import { useAppStore } from '../lib/store';
import { Kbd } from './common';

const ITEMS = [
  { id: 'search', label: 'Search', icon: Search, to: routes.search() },
  { id: 'notes', label: 'Notes', icon: FileText, to: '/notes' },
  { id: 'chat', label: 'Chat', icon: Bot, to: routes.chat() },
  { id: 'graph', label: 'Graph', icon: Network, to: routes.graph() },
  { id: 'health', label: 'Health', icon: Activity, to: routes.health() },
  { id: 'eval', label: 'Eval Lab', icon: FlaskConical, to: routes.eval() },
  { id: 'settings', label: 'Settings', icon: Settings, to: routes.settings() },
] as const;

export function Sidebar({ route }: { route: Route }) {
  const progress = useAppStore((s) => s.progress);
  const setPaletteOpen = useAppStore((s) => s.setPaletteOpen);
  const current = route.segments[0] ?? 'search';
  const busy = (progress?.counts.pending ?? 0) + (progress?.counts.running ?? 0);
  return (
    <nav className="flex w-52 shrink-0 flex-col border-r border-slate-200 bg-slate-50 dark:border-slate-800 dark:bg-slate-950" aria-label="Main navigation">
      <div className="flex items-center gap-2 px-4 py-4">
        <Brain className="text-brand-500" size={22} />
        <span className="text-lg font-bold tracking-tight">Cortex</span>
      </div>
      <button type="button" className="mx-3 mb-3 flex items-center gap-2 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-left text-sm text-slate-500 hover:border-brand-400 dark:border-slate-800 dark:bg-slate-900" onClick={() => setPaletteOpen(true)} data-testid="open-palette">
        <Search size={14} />
        <span className="flex-1">Quick find…</span>
        <Kbd>Ctrl K</Kbd>
      </button>
      <ul className="flex-1 space-y-0.5 px-2">
        {ITEMS.map(({ id, label, icon: Icon, to }) => (
          <li key={id}>
            <button
              type="button"
              data-testid={`nav-${id}`}
              onClick={() => navigate(to)}
              aria-current={current === id ? 'page' : undefined}
              className={`flex w-full items-center gap-2.5 rounded-md px-3 py-2 text-sm font-medium ${current === id ? 'bg-brand-100 text-brand-700 dark:bg-brand-500/15 dark:text-brand-100' : 'text-slate-600 hover:bg-slate-200/60 dark:text-slate-400 dark:hover:bg-slate-800'}`}
            >
              <Icon size={16} />
              {label}
            </button>
          </li>
        ))}
      </ul>
      <button type="button" className="m-3 rounded-md border border-slate-200 px-3 py-2 text-left text-xs text-slate-500 dark:border-slate-800" onClick={() => navigate(routes.health())} data-testid="index-status">
        {progress?.paused ? (
          <span className="flex items-center gap-1.5 text-amber-600">
            <Pause size={12} /> Indexing paused
          </span>
        ) : busy > 0 ? (
          <span className="flex items-center gap-1.5">
            <span className="h-2 w-2 animate-pulse rounded-full bg-brand-500" /> Indexing… {busy} left
          </span>
        ) : (
          <span className="flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-emerald-500" /> Index up to date
          </span>
        )}
        {(progress?.counts.failed ?? 0) > 0 && <span className="mt-1 block text-red-500">{progress?.counts.failed} failed</span>}
      </button>
    </nav>
  );
}
