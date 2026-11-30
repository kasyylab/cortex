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

export function navigate(to: string): void {
  const target = to.startsWith('#') ? to : `#${to}`;
  if (window.location.hash !== target) window.location.hash = target;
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
  note: (id: string, chunkId?: string) => `/notes/${encodeURIComponent(id)}${chunkId ? `?chunk=${encodeURIComponent(chunkId)}` : ''}`,
  chat: (id?: string, ask?: string) => `/chat${id ? `/${encodeURIComponent(id)}` : ''}${ask ? `?ask=${encodeURIComponent(ask)}` : ''}`,
  graph: () => '/graph',
  health: () => '/health',
  eval: () => '/eval',
  settings: () => '/settings',
};
