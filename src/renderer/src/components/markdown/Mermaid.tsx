import type MermaidApi from 'mermaid';
import { useEffect, useId, useState } from 'react';

type Mermaid = typeof MermaidApi;

let mermaidReady: Promise<Mermaid> | null = null;

function loadMermaid(dark: boolean): Promise<Mermaid> {
  mermaidReady ??= import('mermaid').then((m) => m.default);
  return mermaidReady.then((mermaid) => {
    mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: dark ? 'dark' : 'default', fontFamily: 'inherit' });
    return mermaid;
  });
}

/** Renders a Mermaid diagram (lazy-loaded, strict security level: no HTML labels or scripts). */
export function Mermaid({ code }: { code: string }) {
  const id = useId().replace(/[^a-zA-Z0-9]/g, '');
  const [svg, setSvg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    const dark = document.documentElement.classList.contains('dark');
    loadMermaid(dark)
      .then((mermaid) => mermaid.render(`mermaid-${id}`, code))
      .then(({ svg: out }) => {
        if (!cancelled) {
          setSvg(out);
          setError(null);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, [code, id]);
  if (error) {
    return (
      <div className="my-4 rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300">
        Mermaid diagram error: {error}
        <pre className="mt-2 whitespace-pre-wrap">{code}</pre>
      </div>
    );
  }
  if (!svg) return <div className="my-4 text-sm text-slate-400">Rendering diagram…</div>;
  // The SVG comes from mermaid with securityLevel "strict" (sanitized by DOMPurify).
  return <div className="my-4 flex justify-center overflow-x-auto" data-testid="mermaid" dangerouslySetInnerHTML={{ __html: svg }} />;
}
