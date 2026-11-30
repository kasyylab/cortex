import { ExternalLink, FileText, FolderOpen, X } from 'lucide-react';
import { useEffect, useRef } from 'react';
import type { ChunkDetail } from '../../../shared/schemas';
import { invoke, errorText, useIpc } from '../lib/api';
import { navigate, routes } from '../lib/router';
import { useAppStore } from '../lib/store';
import { ErrorNote, FileTypeBadge, Spinner } from './common';

export interface SourceInspectorProps {
  chunkId: string;
  /** Citation number shown in the header, if opened from a citation. */
  index?: number;
  onClose: () => void;
}

const CONTEXT_CHARS = 1600;

export interface PassageSplit {
  before: string;
  passage: string;
  after: string;
  clippedBefore: boolean;
  clippedAfter: boolean;
}

/**
 * Splits the context around a chunk. PDF chunks show their whole page range (mapped by offset);
 * everything else shows a window of the source. If the stored text no longer lines up with the chunk
 * (e.g. the file changed), the chunk text is shown on its own instead of duplicating context.
 */
export function splitPassage(detail: ChunkDetail, contextChars: number): PassageSplit {
  const { chunk } = detail;
  const len = chunk.charEnd - chunk.charStart;
  if (detail.pageText !== null) {
    let at = detail.pageTextStart !== null ? chunk.charStart - detail.pageTextStart : -1;
    if (at < 0 || detail.pageText.slice(at, at + len) !== chunk.text) at = detail.pageText.indexOf(chunk.text);
    if (at >= 0) {
      return { before: detail.pageText.slice(0, at), passage: chunk.text, after: detail.pageText.slice(at + chunk.text.length), clippedBefore: false, clippedAfter: false };
    }
  }
  if (detail.sourceText.slice(chunk.charStart, chunk.charEnd) === chunk.text) {
    const start = Math.max(0, chunk.charStart - contextChars);
    const end = Math.min(detail.sourceText.length, chunk.charEnd + contextChars);
    return {
      before: detail.sourceText.slice(start, chunk.charStart),
      passage: chunk.text,
      after: detail.sourceText.slice(chunk.charEnd, end),
      clippedBefore: start > 0,
      clippedAfter: end < detail.sourceText.length,
    };
  }
  return { before: '', passage: chunk.text, after: '', clippedBefore: false, clippedAfter: false };
}

/** Shows the exact cited passage highlighted in its document context (heading, lines, PDF page). */
export function SourceInspector({ chunkId, index, onClose }: SourceInspectorProps) {
  const { data, error, loading } = useIpc('chunks.get', { id: chunkId }, chunkId);
  const markRef = useRef<HTMLElement | null>(null);
  const toast = useAppStore((s) => s.toast);

  useEffect(() => {
    markRef.current?.scrollIntoView({ block: 'center' });
  }, [data]);

  return (
    <aside className="flex h-full w-full flex-col border-l border-slate-200 bg-slate-50/60 dark:border-slate-800 dark:bg-slate-900/40" data-testid="source-inspector" aria-label="Source inspector">
      <header className="flex items-center gap-2 border-b border-slate-200 px-4 py-2.5 dark:border-slate-800">
        <FileText size={16} className="text-slate-400" />
        <h2 className="flex-1 truncate text-sm font-semibold">
          {index !== undefined && <span className="mr-1.5 rounded bg-brand-100 px-1.5 py-0.5 text-xs text-brand-700 dark:bg-brand-500/20 dark:text-brand-100">[{index}]</span>}
          Source Inspector
        </h2>
        <button type="button" className="btn btn-ghost p-1" onClick={onClose} aria-label="Close inspector">
          <X size={16} />
        </button>
      </header>
      {loading && (
        <div className="p-4">
          <Spinner label="Loading source…" />
        </div>
      )}
      {error && (
        <div className="p-4">
          <ErrorNote message={error} />
        </div>
      )}
      {data && <InspectorBody detail={data} markRef={markRef} onError={(m) => toast('error', m)} />}
    </aside>
  );
}

function InspectorBody({ detail, markRef, onError }: { detail: ChunkDetail; markRef: React.RefObject<HTMLElement | null>; onError: (m: string) => void }) {
  const { chunk, doc } = detail;
  const { before, passage, after, clippedBefore, clippedAfter } = splitPassage(detail, CONTEXT_CHARS);
  const location = chunk.pageStart !== null ? `Page ${chunk.pageStart}${chunk.pageEnd && chunk.pageEnd !== chunk.pageStart ? `–${chunk.pageEnd}` : ''}` : chunk.lineStart !== null ? `Lines ${chunk.lineStart}–${chunk.lineEnd ?? chunk.lineStart}` : '';
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="space-y-1 border-b border-slate-200 px-4 py-3 dark:border-slate-800">
        <div className="flex items-center gap-2">
          <FileTypeBadge type={doc.fileType} />
          <span className="truncate font-medium" data-testid="inspector-title">
            {doc.title}
          </span>
        </div>
        <p className="truncate text-xs text-slate-500" title={chunk.headingPath}>
          {chunk.headingPath}
        </p>
        <p className="text-xs text-slate-500" data-testid="inspector-location">
          {location} · {doc.relPath}
        </p>
        <div className="flex gap-1.5 pt-1">
          <button type="button" className="btn px-2 py-1 text-xs" onClick={() => navigate(routes.note(doc.id, chunk.id))}>
            <FileText size={13} /> Open note
          </button>
          <button type="button" className="btn px-2 py-1 text-xs" onClick={() => invoke('docs.reveal', { id: doc.id }).catch((e: unknown) => onError(errorText(e)))}>
            <FolderOpen size={13} /> Reveal
          </button>
          <button type="button" className="btn px-2 py-1 text-xs" onClick={() => invoke('docs.openExternal', { id: doc.id }).catch((e: unknown) => onError(errorText(e)))}>
            <ExternalLink size={13} /> Open with app
          </button>
        </div>
      </div>
      <div className="selectable min-h-0 flex-1 overflow-y-auto px-4 py-3 font-mono text-[12.5px] leading-6 whitespace-pre-wrap text-slate-500 dark:text-slate-400">
        {clippedBefore && '…'}
        {before}
        <mark ref={markRef} data-testid="inspector-passage" className="text-slate-900 dark:text-amber-50">
          {passage}
        </mark>
        {after}
        {clippedAfter && '…'}
      </div>
    </div>
  );
}
