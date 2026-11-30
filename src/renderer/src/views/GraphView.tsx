import { forceCenter, forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY, type Simulation, type SimulationLinkDatum, type SimulationNodeDatum } from 'd3-force';
import { FileText, Network, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { GraphDataDto } from '../../../shared/schemas';
import { Empty, ErrorNote, FileTypeBadge, Spinner } from '../components/common';
import { errorText, invoke, useIpc } from '../lib/api';
import { navigate, routes } from '../lib/router';
import { useAppStore } from '../lib/store';

type GNode = GraphDataDto['nodes'][number] & SimulationNodeDatum;
type GLink = SimulationLinkDatum<GNode> & { kind: 'link' | 'semantic'; weight: number };

const PALETTE = ['#4f6bff', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#06b6d4', '#ec4899', '#84cc16'];

/** Interactive force-directed knowledge graph: solid = [[links]], dashed = semantic similarity. */
export function GraphView() {
  const settings = useAppStore((s) => s.settings);
  const [threshold, setThreshold] = useState(settings?.graph.semanticThreshold ?? 0.55);
  const [semantic, setSemantic] = useState(true);
  const [rootId, setRootId] = useState('');
  const [tag, setTag] = useState('');
  const [highlightOrphans, setHighlightOrphans] = useState(false);
  const [search, setSearch] = useState('');
  const [data, setData] = useState<GraphDataDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<GNode | null>(null);
  const roots = useIpc('roots.list', undefined);
  const suggest = useIpc('docs.suggest', undefined);
  const docsVersion = useAppStore((s) => s.docsVersion);

  useEffect(() => {
    let cancelled = false;
    const t = setTimeout(() => {
      invoke('graph.get', { includeSemantic: semantic, threshold, rootIds: rootId ? [rootId] : undefined, tags: tag ? [tag] : undefined })
        .then((d) => !cancelled && (setData(d), setError(null)))
        .catch((e: unknown) => !cancelled && setError(errorText(e)));
    }, 150);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [semantic, threshold, rootId, tag, docsVersion]);

  const rootColor = useMemo(() => {
    const m = new Map<string, string>();
    roots.data?.forEach((r, i) => m.set(r.id, PALETTE[i % PALETTE.length] ?? '#4f6bff'));
    return m;
  }, [roots.data]);

  const counts = data ? { nodes: data.nodes.length, links: data.edges.filter((e) => e.kind === 'link').length, semantic: data.edges.filter((e) => e.kind === 'semantic').length, orphans: data.nodes.filter((n) => n.orphan).length } : null;

  return (
    <div className="flex h-full min-h-0">
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex flex-wrap items-center gap-3 border-b border-slate-200 px-4 py-2 text-sm dark:border-slate-800" data-testid="graph-controls">
          <input className="input w-48" placeholder="Find node…" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search nodes" />
          <select className="input w-40" value={rootId} onChange={(e) => setRootId(e.target.value)} aria-label="Folder filter">
            <option value="">All folders</option>
            {roots.data?.map((r) => (
              <option key={r.id} value={r.id}>
                {r.label}
              </option>
            ))}
          </select>
          <select className="input w-40" value={tag} onChange={(e) => setTag(e.target.value)} aria-label="Tag filter">
            <option value="">All tags</option>
            {suggest.data?.tags.map((t) => (
              <option key={t.tag} value={t.tag}>
                #{t.tag}
              </option>
            ))}
          </select>
          <label className="flex items-center gap-1.5">
            <input type="checkbox" checked={semantic} onChange={(e) => setSemantic(e.target.checked)} /> Semantic edges
          </label>
          <label className="flex items-center gap-2">
            Similarity ≥ <span className="w-9 font-mono">{threshold.toFixed(2)}</span>
            <input type="range" min={0.1} max={0.95} step={0.01} value={threshold} disabled={!semantic} onChange={(e) => setThreshold(Number(e.target.value))} aria-label="Similarity threshold" data-testid="threshold-slider" />
          </label>
          <label className="flex items-center gap-1.5">
            <input type="checkbox" checked={highlightOrphans} onChange={(e) => setHighlightOrphans(e.target.checked)} /> Highlight orphans
          </label>
          {counts && (
            <span className="ml-auto text-xs text-slate-500" data-testid="graph-counts">
              {counts.nodes} notes · {counts.links} links · {counts.semantic} semantic · {counts.orphans} orphans
            </span>
          )}
        </div>
        <div className="relative min-h-0 flex-1">
          {error && (
            <div className="p-4">
              <ErrorNote message={error} />
            </div>
          )}
          {!data && !error && (
            <div className="p-4">
              <Spinner label="Building graph…" />
            </div>
          )}
          {data && data.nodes.length === 0 && <Empty title="Nothing to show" icon={<Network size={28} className="text-slate-300" />}>Index some notes or relax the filters.</Empty>}
          {data && data.nodes.length > 0 && <GraphCanvas data={data} colorFor={(n) => rootColor.get(n.rootId) ?? '#4f6bff'} search={search} highlightOrphans={highlightOrphans} onSelect={setSelected} selectedId={selected?.id ?? null} />}
          <div className="pointer-events-none absolute bottom-3 left-3 rounded-md bg-white/90 px-3 py-2 text-xs text-slate-600 shadow dark:bg-slate-900/90 dark:text-slate-300">
            <div className="flex items-center gap-2">
              <span className="inline-block h-0.5 w-6 bg-slate-500" /> explicit [[link]]
            </div>
            <div className="flex items-center gap-2">
              <span className="inline-block h-0 w-6 border-t-2 border-dashed border-violet-400" /> semantic similarity
            </div>
            <div className="text-slate-400">Scroll to zoom · drag to pan · drag nodes</div>
          </div>
        </div>
      </div>
      {selected && (
        <aside className="w-72 shrink-0 space-y-3 border-l border-slate-200 p-4 dark:border-slate-800" data-testid="graph-preview">
          <div className="flex items-start gap-2">
            <FileTypeBadge type={selected.fileType} />
            <h2 className="flex-1 font-semibold">{selected.title}</h2>
            <button type="button" className="btn btn-ghost p-1" aria-label="Close preview" onClick={() => setSelected(null)}>
              <X size={14} />
            </button>
          </div>
          <p className="text-xs break-all text-slate-500">{selected.relPath}</p>
          <p className="text-sm">
            {selected.linkDegree} explicit link(s) · {selected.degree - selected.linkDegree} semantic {selected.orphan && <span className="chip ml-1 text-red-600">orphan</span>}
          </p>
          <div className="flex flex-wrap gap-1">
            {selected.tags.map((t) => (
              <span key={t} className="chip">
                #{t}
              </span>
            ))}
          </div>
          <button type="button" className="btn btn-primary w-full justify-center" onClick={() => navigate(routes.note(selected.id))}>
            <FileText size={14} /> Open note
          </button>
        </aside>
      )}
    </div>
  );
}

interface CanvasProps {
  data: GraphDataDto;
  colorFor: (n: GNode) => string;
  search: string;
  highlightOrphans: boolean;
  selectedId: string | null;
  onSelect: (n: GNode | null) => void;
}

function GraphCanvas({ data, colorFor, search, highlightOrphans, selectedId, onSelect }: CanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const state = useRef({ x: 0, y: 0, k: 1 });
  const nodesRef = useRef<GNode[]>([]);
  const linksRef = useRef<GLink[]>([]);
  const simRef = useRef<Simulation<GNode, GLink> | null>(null);
  const hover = useRef<GNode | null>(null);
  const draw = useRef<() => void>(() => undefined);
  const propsRef = useRef({ colorFor, search, highlightOrphans, selectedId });
  propsRef.current = { colorFor, search, highlightOrphans, selectedId };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const previous = new Map(nodesRef.current.map((n) => [n.id, n]));
    const nodes: GNode[] = data.nodes.map((n) => {
      const p = previous.get(n.id);
      return { ...n, x: p?.x, y: p?.y };
    });
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const links: GLink[] = data.edges.filter((e) => byId.has(e.source) && byId.has(e.target)).map((e) => ({ source: e.source, target: e.target, kind: e.kind, weight: e.weight }));
    nodesRef.current = nodes;
    linksRef.current = links;

    const radius = (n: GNode): number => 4 + Math.min(10, Math.sqrt(n.degree) * 2.2);
    const resize = (): void => {
      const dpr = window.devicePixelRatio || 1;
      const rect = canvas.getBoundingClientRect();
      canvas.width = Math.max(1, rect.width * dpr);
      canvas.height = Math.max(1, rect.height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (state.current.x === 0 && state.current.y === 0) state.current = { x: rect.width / 2, y: rect.height / 2, k: 1 };
      draw.current();
    };

    draw.current = () => {
      const { colorFor: color, search: q, highlightOrphans: orphans, selectedId: sel } = propsRef.current;
      const rect = canvas.getBoundingClientRect();
      const dark = document.documentElement.classList.contains('dark');
      ctx.save();
      ctx.clearRect(0, 0, rect.width, rect.height);
      ctx.translate(state.current.x, state.current.y);
      ctx.scale(state.current.k, state.current.k);
      const needle = q.trim().toLowerCase();
      for (const l of links) {
        const s = l.source as GNode;
        const t = l.target as GNode;
        if (s.x === undefined || t.x === undefined) continue;
        ctx.beginPath();
        ctx.setLineDash(l.kind === 'semantic' ? [4, 4] : []);
        ctx.strokeStyle = l.kind === 'semantic' ? (dark ? 'rgba(167,139,250,0.55)' : 'rgba(139,92,246,0.5)') : dark ? 'rgba(148,163,184,0.6)' : 'rgba(71,85,105,0.55)';
        ctx.lineWidth = (l.kind === 'semantic' ? 1 : 1.4) / state.current.k;
        ctx.moveTo(s.x, s.y ?? 0);
        ctx.lineTo(t.x, t.y ?? 0);
        ctx.stroke();
      }
      ctx.setLineDash([]);
      for (const n of nodes) {
        if (n.x === undefined || n.y === undefined) continue;
        const match = needle !== '' && n.title.toLowerCase().includes(needle);
        const dim = needle !== '' && !match;
        ctx.beginPath();
        ctx.arc(n.x, n.y, radius(n), 0, Math.PI * 2);
        ctx.globalAlpha = dim ? 0.2 : 1;
        ctx.fillStyle = color(n);
        ctx.fill();
        if ((orphans && n.orphan) || n.id === sel || match || hover.current === n) {
          ctx.lineWidth = 2.5 / state.current.k;
          ctx.strokeStyle = orphans && n.orphan ? '#ef4444' : dark ? '#f8fafc' : '#0f172a';
          ctx.stroke();
        }
        if (state.current.k > 0.6 || match || hover.current === n || n.id === sel) {
          ctx.fillStyle = dark ? '#e2e8f0' : '#1e293b';
          ctx.font = `${12 / state.current.k}px system-ui, sans-serif`;
          ctx.fillText(n.title, n.x + radius(n) + 3 / state.current.k, n.y + 4 / state.current.k);
        }
        ctx.globalAlpha = 1;
      }
      ctx.restore();
    };

    simRef.current?.stop();
    const sim = forceSimulation<GNode, GLink>(nodes)
      .force('charge', forceManyBody<GNode>().strength(-160))
      .force('link', forceLink<GNode, GLink>(links).id((n) => n.id).distance((l) => (l.kind === 'semantic' ? 110 : 70)).strength((l) => (l.kind === 'semantic' ? 0.15 * l.weight : 0.6)))
      .force('center', forceCenter(0, 0))
      // Weak gravity keeps unlinked (orphan) notes on screen instead of drifting away.
      .force('x', forceX<GNode>(0).strength(0.06))
      .force('y', forceY<GNode>(0).strength(0.06))
      .force('collide', forceCollide<GNode>().radius((n) => radius(n) + 6))
      .on('tick', () => draw.current());
    simRef.current = sim;

    const toWorld = (ev: MouseEvent): [number, number] => {
      const rect = canvas.getBoundingClientRect();
      return [(ev.clientX - rect.left - state.current.x) / state.current.k, (ev.clientY - rect.top - state.current.y) / state.current.k];
    };
    const pick = (ev: MouseEvent): GNode | null => {
      const [x, y] = toWorld(ev);
      let best: GNode | null = null;
      let bestD = Infinity;
      for (const n of nodes) {
        const d = Math.hypot((n.x ?? 0) - x, (n.y ?? 0) - y);
        if (d < radius(n) + 4 / state.current.k && d < bestD) {
          best = n;
          bestD = d;
        }
      }
      return best;
    };

    let drag: { node: GNode | null; startX: number; startY: number; ox: number; oy: number; moved: boolean } | null = null;
    const onDown = (ev: MouseEvent): void => {
      const node = pick(ev);
      drag = { node, startX: ev.clientX, startY: ev.clientY, ox: state.current.x, oy: state.current.y, moved: false };
      if (node) {
        node.fx = node.x;
        node.fy = node.y;
        sim.alphaTarget(0.25).restart();
      }
    };
    const onMove = (ev: MouseEvent): void => {
      if (!drag) {
        const h = pick(ev);
        if (h !== hover.current) {
          hover.current = h;
          canvas.style.cursor = h ? 'pointer' : 'grab';
          draw.current();
        }
        return;
      }
      if (Math.hypot(ev.clientX - drag.startX, ev.clientY - drag.startY) > 3) drag.moved = true;
      if (drag.node) {
        const [x, y] = toWorld(ev);
        drag.node.fx = x;
        drag.node.fy = y;
      } else {
        state.current.x = drag.ox + ev.clientX - drag.startX;
        state.current.y = drag.oy + ev.clientY - drag.startY;
        draw.current();
      }
    };
    const onUp = (): void => {
      if (drag?.node) {
        drag.node.fx = null;
        drag.node.fy = null;
        sim.alphaTarget(0);
        if (!drag.moved) onSelect(drag.node);
      } else if (drag && !drag.moved) onSelect(null);
      drag = null;
    };
    const onWheel = (ev: WheelEvent): void => {
      ev.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const mx = ev.clientX - rect.left;
      const my = ev.clientY - rect.top;
      const k = Math.min(4, Math.max(0.15, state.current.k * Math.exp(-ev.deltaY * 0.0015)));
      state.current.x = mx - ((mx - state.current.x) * k) / state.current.k;
      state.current.y = my - ((my - state.current.y) * k) / state.current.k;
      state.current.k = k;
      draw.current();
    };
    const onDbl = (ev: MouseEvent): void => {
      const n = pick(ev);
      if (n) navigate(routes.note(n.id));
    };
    canvas.addEventListener('mousedown', onDown);
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    canvas.addEventListener('wheel', onWheel, { passive: false });
    canvas.addEventListener('dblclick', onDbl);
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);
    resize();
    return () => {
      sim.stop();
      ro.disconnect();
      canvas.removeEventListener('mousedown', onDown);
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      canvas.removeEventListener('wheel', onWheel);
      canvas.removeEventListener('dblclick', onDbl);
    };
  }, [data, onSelect]);

  useEffect(() => {
    draw.current();
    // Center the first search match.
    const needle = search.trim().toLowerCase();
    if (!needle) return;
    const match = nodesRef.current.find((n) => n.title.toLowerCase().includes(needle));
    const canvas = canvasRef.current;
    if (match && canvas && match.x !== undefined && match.y !== undefined) {
      const rect = canvas.getBoundingClientRect();
      state.current.x = rect.width / 2 - match.x * state.current.k;
      state.current.y = rect.height / 2 - (match.y ?? 0) * state.current.k;
      draw.current();
    }
  }, [search, highlightOrphans, selectedId, colorFor]);

  return <canvas ref={canvasRef} className="h-full w-full cursor-grab" data-testid="graph-canvas" aria-label={`Knowledge graph with ${data.nodes.length} notes`} role="img" />;
}
