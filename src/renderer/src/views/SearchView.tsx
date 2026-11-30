import { Filter, Search } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type { SearchFiltersDto, SearchResponse } from '../../../shared/schemas';
import { Empty, ErrorNote, FileTypeBadge, Snippet, Spinner } from '../components/common';
import { ScoreBreakdown } from '../components/ScoreBreakdown';
import { errorText, invoke, useIpc } from '../lib/api';
import { navigate, routes, type Route } from '../lib/router';
import { useAppStore } from '../lib/store';

type Mode = 'hybrid' | 'lexical' | 'vector';
const TYPES = ['markdown', 'pdf', 'docx', 'code', 'text'] as const;

export function SearchView({ route }: { route: Route }) {
  const initial = route.query.get('q') ?? '';
  const initialTag = route.query.get('tag') ?? '';
  const [query, setQuery] = useState(initial);
  const [mode, setMode] = useState<Mode>('hybrid');
  const [types, setTypes] = useState<string[]>([]);
  const [rootId, setRootId] = useState('');
  const [tag, setTag] = useState(initialTag);
  const [after, setAfter] = useState('');
  const [before, setBefore] = useState('');
  const [fmKey, setFmKey] = useState('');
  const [fmValue, setFmValue] = useState('');
  const [showFilters, setShowFilters] = useState(initialTag !== '');
  const [res, setRes] = useState<SearchResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  // Re-run the query while indexing so results appear as documents are added.
  const docsVersion = useAppStore((s) => s.docsVersion);
  const roots = useIpc('roots.list', undefined);
  const suggestions = useIpc('docs.suggest', undefined);

  useEffect(() => setQuery(initial), [initial]);
  useEffect(() => {
    // `/search?tag=x` (tag chips) pre-selects the Tag filter.
    if (!initialTag) return;
    setTag(initialTag);
    setShowFilters(true);
  }, [initialTag]);
  // With a tag but no text, list every note carrying the tag (inline #tags and frontmatter tags).
  const tagged = useIpc('docs.list', { tag: tag || undefined, limit: 500 }, query.trim() === '' && tag ? `${tag}|${docsVersion}` : null);

  const filters = useMemo((): SearchFiltersDto => {
    const f: SearchFiltersDto = {};
    if (types.length) f.fileTypes = types as SearchFiltersDto['fileTypes'];
    if (rootId) f.rootIds = [rootId];
    if (tag) f.tags = [tag];
    if (after) f.modifiedAfter = new Date(after).getTime();
    if (before) f.modifiedBefore = new Date(before).getTime() + 86_399_999;
    if (fmKey.trim() && fmValue.trim()) f.frontmatter = { [fmKey.trim()]: fmValue.trim() };
    return f;
  }, [types, rootId, tag, after, before, fmKey, fmValue]);

  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setRes(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    const timer = setTimeout(() => {
      invoke('search.query', { query: q, mode, filters, limit: 30, prefix: true })
        .then((r) => {
          if (!cancelled) {
            setRes(r);
            setError(null);
          }
        })
        .catch((err: unknown) => !cancelled && setError(errorText(err)))
        .finally(() => !cancelled && setLoading(false));
    }, 120);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, mode, filters, docsVersion]);

  const activeFilters = Object.keys(filters).length;
  return (
    <div className="flex h-full flex-col">
      <div className="border-b border-slate-200 px-6 py-4 dark:border-slate-800">
        <div className="flex items-center gap-2">
          <div className="relative flex-1">
            <Search size={16} className="absolute top-2.5 left-3 text-slate-400" />
            <input
              autoFocus
              className="input h-10 pl-9 text-base"
              placeholder='Search your knowledge base — try "forgetting curve", stiinta, or "exact phrase" -exclude'
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label="Search query"
              data-testid="search-input"
            />
          </div>
          <div className="flex rounded-md border border-slate-300 p-0.5 dark:border-slate-700" role="radiogroup" aria-label="Search mode">
            {(['hybrid', 'lexical', 'vector'] as const).map((m) => (
              <button key={m} type="button" role="radio" aria-checked={mode === m} onClick={() => setMode(m)} className={`rounded px-2.5 py-1 text-xs font-medium capitalize ${mode === m ? 'bg-brand-600 text-white' : 'text-slate-600 dark:text-slate-400'}`}>
                {m}
              </button>
            ))}
          </div>
          <button type="button" className={`btn ${activeFilters ? 'border-brand-500 text-brand-600' : ''}`} onClick={() => setShowFilters(!showFilters)} aria-expanded={showFilters}>
            <Filter size={14} /> Filters{activeFilters ? ` (${activeFilters})` : ''}
          </button>
        </div>
        {showFilters && (
          <div className="mt-3 grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="search-filters">
            <div>
              <span className="label">File type</span>
              <div className="flex flex-wrap gap-1">
                {TYPES.map((t) => (
                  <label key={t} className="chip cursor-pointer">
                    <input type="checkbox" checked={types.includes(t)} onChange={(e) => setTypes(e.target.checked ? [...types, t] : types.filter((x) => x !== t))} /> {t}
                  </label>
                ))}
              </div>
            </div>
            <label>
              <span className="label">Folder</span>
              <select className="input" value={rootId} onChange={(e) => setRootId(e.target.value)}>
                <option value="">All folders</option>
                {roots.data?.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span className="label">Tag</span>
              <select className="input" value={tag} onChange={(e) => setTag(e.target.value)} aria-label="Tag filter">
                <option value="">Any tag</option>
                {tag && !suggestions.data?.tags.some((t) => t.tag === tag) && <option value={tag}>#{tag}</option>}
                {suggestions.data?.tags.map((t) => (
                  <option key={t.tag} value={t.tag}>
                    #{t.tag} ({t.count})
                  </option>
                ))}
              </select>
            </label>
            <div className="grid grid-cols-2 gap-2">
              <label>
                <span className="label">Modified after</span>
                <input type="date" className="input" value={after} onChange={(e) => setAfter(e.target.value)} />
              </label>
              <label>
                <span className="label">before</span>
                <input type="date" className="input" value={before} onChange={(e) => setBefore(e.target.value)} />
              </label>
            </div>
            <div className="col-span-2 grid grid-cols-2 gap-2">
              <label>
                <span className="label">Frontmatter field</span>
                <input className="input" placeholder="e.g. location" value={fmKey} onChange={(e) => setFmKey(e.target.value)} />
              </label>
              <label>
                <span className="label">equals</span>
                <input className="input" placeholder="e.g. Brașov" value={fmValue} onChange={(e) => setFmValue(e.target.value)} />
              </label>
            </div>
          </div>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4">
        {error && <ErrorNote message={error} />}
        {!query.trim() && tag && (
          <div data-testid="tagged-notes">
            <div className="mb-3 text-xs text-slate-500">
              {tagged.data ? `${tagged.data.length} note(s) tagged` : 'Notes tagged'} <span className="chip">#{tag}</span>
            </div>
            {tagged.error && <ErrorNote message={tagged.error} />}
            <ul className="space-y-2">
              {tagged.data?.map((d) => (
                <li key={d.id}>
                  <button type="button" className="card block w-full text-left hover:border-brand-400" onClick={() => navigate(routes.note(d.id))} data-testid="tagged-note">
                    <div className="flex items-center gap-2">
                      <FileTypeBadge type={d.fileType} />
                      <span className="font-semibold">{d.title}</span>
                      <span className="truncate text-xs text-slate-400">{d.relPath}</span>
                    </div>
                    <div className="mt-1.5 flex flex-wrap gap-1">
                      {d.tags.map((t) => (
                        <span key={t} className="chip">
                          #{t}
                        </span>
                      ))}
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
        {!query.trim() && !tag && (
          <Empty title="Hybrid search" icon={<Search size={28} className="text-slate-300" />}>
            BM25 keyword ranking and semantic vector similarity are fused with Reciprocal Rank Fusion. Each result shows its lexical rank, vector rank, and RRF score.
          </Empty>
        )}
        {res && (
          <div className="mb-3 flex items-center gap-3 text-xs text-slate-500" data-testid="search-meta">
            <span>
              {res.results.length} results · {res.lexicalCount} lexical / {res.vectorCount} vector candidates · {res.tookMs} ms
            </span>
            {loading && <Spinner />}
            {res.vectorError && <span className="text-amber-600">Vector search unavailable: {res.vectorError}</span>}
          </div>
        )}
        {res && res.results.length === 0 && query.trim() && <Empty title="No results">Try fewer words, another mode, or remove filters.</Empty>}
        <ol className="space-y-2" data-testid="search-results">
          {res?.results.map((r) => (
            <li key={r.chunkId}>
              <button type="button" className="card block w-full text-left hover:border-brand-400" onClick={() => navigate(routes.note(r.docId, r.chunkId))} data-testid="search-result">
                <div className="flex items-center gap-2">
                  <FileTypeBadge type={r.fileType} />
                  <span className="font-semibold">{r.title}</span>
                  <span className="truncate text-xs text-slate-400">{r.headingPath}</span>
                  {r.pageStart !== null && <span className="chip">p. {r.pageStart}</span>}
                  <span className="ml-auto">
                    <ScoreBreakdown lexicalRank={r.lexicalRank} vectorRank={r.vectorRank} rrfScore={r.rrfScore} vectorScore={r.vectorScore} lexicalScore={r.lexicalScore} />
                  </span>
                </div>
                <Snippet parts={r.snippet} className="mt-1.5 line-clamp-3" />
                <div className="mt-1.5 flex flex-wrap gap-1">
                  <span className="text-xs text-slate-400">{r.relPath}</span>
                  {r.tags.map((t) => (
                    <span key={t} className="chip">
                      #{t}
                    </span>
                  ))}
                </div>
              </button>
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}
