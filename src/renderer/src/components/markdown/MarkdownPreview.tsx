import { memo, type ReactNode } from 'react';
import ReactMarkdown, { defaultUrlTransform, type Components } from 'react-markdown';
import rehypeHighlight from 'rehype-highlight';
import rehypeKatex from 'rehype-katex';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import { CITATION_PREFIX, WIKILINK_PREFIX, decodeWikilink, remarkCortex } from './remarkCortex';
import { Mermaid } from './Mermaid';
import { buildAssetUrl, isLocalImageRef } from '../../../../shared/assetUrl';

export interface MarkdownPreviewProps {
  source: string;
  onOpenLink?: (target: string, heading: string | null) => void;
  onCitation?: (index: number) => void;
  citations?: boolean;
  /** Citation numbers that resolve to a source (others render as plain text). */
  validCitations?: ReadonlySet<number>;
  /** Note the source belongs to; enables relative local images via cortex-asset://. */
  docId?: string;
  className?: string;
}

function textOf(children: ReactNode): string {
  if (typeof children === 'string') return children;
  if (Array.isArray(children)) return children.map(textOf).join('');
  return '';
}

/** GFM + KaTeX math + highlighted code + Mermaid + clickable [[wikilinks]] and [n] citations. */
export const MarkdownPreview = memo(function MarkdownPreview({ source, onOpenLink, onCitation, citations = false, validCitations, docId, className }: MarkdownPreviewProps) {
  const components: Components = {
    a({ href, children }) {
      if (href?.startsWith(WIKILINK_PREFIX)) {
        const { target, heading } = decodeWikilink(href);
        return (
          <button type="button" className="text-brand-600 underline decoration-dotted underline-offset-2 hover:decoration-solid dark:text-brand-400" onClick={() => onOpenLink?.(target, heading)} title={`Open [[${target}]]`}>
            {children}
          </button>
        );
      }
      if (href?.startsWith(CITATION_PREFIX)) {
        const n = Number(href.slice(CITATION_PREFIX.length));
        if (validCitations && !validCitations.has(n)) return <span>[{n}]</span>;
        return (
          <button
            type="button"
            data-testid={`citation-${n}`}
            className="mx-0.5 inline-flex h-5 min-w-5 -translate-y-0.5 items-center justify-center rounded bg-brand-100 px-1 text-[11px] font-semibold text-brand-700 hover:bg-brand-500 hover:text-white dark:bg-brand-500/20 dark:text-brand-100"
            onClick={() => onCitation?.(n)}
            title={`Show source [${n}]`}
          >
            {n}
          </button>
        );
      }
      return (
        <a href={href} target="_blank" rel="noreferrer noopener">
          {children}
        </a>
      );
    },
    code({ className: cls, children }) {
      if (cls?.includes('language-mermaid')) return <Mermaid code={textOf(children).trim()} />;
      return <code className={cls}>{children}</code>;
    },
    img({ src, alt }) {
      if (typeof src === 'string' && /^(https?:|data:image\/)/.test(src)) return <img src={src} alt={alt ?? ''} className="max-w-full rounded" loading="lazy" />;
      // Local files go through the PathGuard-checked cortex-asset:// protocol (never file://).
      if (typeof src === 'string' && docId && isLocalImageRef(src)) {
        return <img src={buildAssetUrl(docId, src)} alt={alt ?? ''} className="max-w-full rounded" loading="lazy" data-testid="local-image" />;
      }
      return <span className="chip">image: {alt}</span>;
    },
  };
  return (
    <div className={`prose-cortex ${className ?? ''}`}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath, [remarkCortex, { citations }]]}
        rehypePlugins={[rehypeKatex, [rehypeHighlight, { plainText: ['mermaid'], detect: false }]]}
        urlTransform={(url) => (url.startsWith(WIKILINK_PREFIX) || url.startsWith(CITATION_PREFIX) ? url : defaultUrlTransform(url))}
        components={components}
      >
        {source}
      </ReactMarkdown>
    </div>
  );
});
