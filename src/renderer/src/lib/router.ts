import { useEffect, useState } from 'react';

export interface Route {
  path: string;
  segments: string[];
  query: URLSearchParams;
}

export function parseHash(hash: string): Route {
  const raw = hash.replace(/^#/, '') || '/';
  const [p = '/', q = ''] = raw.split('?', 2);
  const path = p.startsWith('/') ? p : `/${p}`;
  return { path, segments: path.split('/').filter(Boolean).map(decodeURIComponent), query: new URLSearchParams(q) };
}

/** Returns false to block a navigation (e.g. to ask about unsaved changes first). */
export type NavigationGuard = (to: string) => boolean;

let guard: NavigationGuard | null = null;

/** Installs a guard consulted by navigate(); returns a function that removes it. */
export function setNavigationGuard(g: NavigationGuard): () => void {
  guard = g;
  return () => {
    if (guard === g) guard = null;
  };
}

export function navigate(to: string, opts: { force?: boolean } = {}): void {
  const target = to.startsWith('#') ? to : `#${to}`;
  if (window.location.hash === target) return;
  if (!opts.force && guard && !guard(to.replace(/^#/, ''))) return;
  window.location.hash = target;
}

export function useRoute(): Route {
  const [route, setRoute] = useState(() => parseHash(window.location.hash));
  useEffect(() => {
    const onChange = (): void => setRoute(parseHash(window.location.hash));
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  return route;
}

export const routes = {
  search: (q?: string) => (q ? `/search?q=${encodeURIComponent(q)}` : '/search'),
  searchTag: (tag: string) => `/search?tag=${encodeURIComponent(tag.replace(/^#/, ''))}`,
  note: (id: string, chunkId?: string, heading?: string) => {
    const q = new URLSearchParams();
    if (chunkId) q.set('chunk', chunkId);
    if (heading) q.set('heading', heading);
    const qs = q.toString().replace(/\+/g, '%20');
    return `/notes/${encodeURIComponent(id)}${qs ? `?${qs}` : ''}`;
  },
  chat: (id?: string, ask?: string) => `/chat${id ? `/${encodeURIComponent(id)}` : ''}${ask ? `?ask=${encodeURIComponent(ask)}` : ''}`,
  graph: () => '/graph',
  health: () => '/health',
  eval: () => '/eval',
  settings: () => '/settings',
};
