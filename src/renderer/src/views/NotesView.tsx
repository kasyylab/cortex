import { Columns2, Eye, ExternalLink, FileText, FolderOpen, Link2, Pencil, PencilLine, Plus, Save, Trash2, Upload } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { findHeading, headingSlug } from '../../../domain/markdown/structure';
import type { DocDetail } from '../../../shared/schemas';
import { Empty, ErrorNote, FileTypeBadge, Spinner } from '../components/common';
import { Dialog } from '../components/Dialog';
import { FrontmatterEditor } from '../components/editor/FrontmatterEditor';
import { splitFrontmatter } from '../components/editor/frontmatter';
import { MarkdownEditor, type MarkdownEditorHandle } from '../components/editor/MarkdownEditor';
import { MarkdownPreview } from '../components/markdown/MarkdownPreview';
import { errorText, invoke, useEvent, useIpc } from '../lib/api';
import { formatDate } from '../lib/format';
import { navigate, routes, setNavigationGuard, type Route } from '../lib/router';
import { useAppStore } from '../lib/store';

type ViewMode = 'edit' | 'split' | 'preview';
type SaveState = 'idle' | 'pending' | 'saving' | 'saved' | 'error';

const DEFAULT_EDITOR = { autoSave: true, autoSaveDelayMs: 1500 };

export function NotesView({ route }: { route: Route }) {
  const docId = route.segments[1] ?? null;
  const chunkId = route.query.get('chunk');
  const heading = route.query.get('heading');
  const docsVersion = useAppStore((s) => s.docsVersion);
  const [filter, setFilter] = useState('');
  const docs = useIpc('docs.list', { query: filter || undefined, limit: 2000 }, `${filter}|${docsVersion}`);
  const toast = useAppStore((s) => s.toast);

  return (
    <div className="flex h-full min-h-0">
      <aside className="flex w-64 shrink-0 flex-col border-r border-slate-200 dark:border-slate-800">
        <div className="flex gap-1.5 p-3">
          <input className="input" placeholder="Filter notes…" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Filter notes" />
          <button
            type="button"
            className="btn px-2"
            title="New note"
            aria-label="New note"
            onClick={() =>
              invoke('docs.create', { title: `Untitled ${new Date().toISOString().slice(0, 16).replace('T', ' ').replace(':', '')}` })
                .then((d) => navigate(routes.note(d.id)))
                .catch((e: unknown) => toast('error', errorText(e)))
            }
          >
            <Plus size={15} />
          </button>
          <button
            type="button"
            className="btn px-2"
            title="Import files"
            aria-label="Import files"
            onClick={() =>
              invoke('docs.pickAndImport')
                .then((r) => {
                  const first = r.imported[0] ?? r.opened[0];
                  if (r.imported.length) toast('success', `Imported ${r.imported.length} file(s) into the Inbox`);
                  for (const rej of r.rejected) toast('error', `${rej.path}: ${rej.reason}`);
                  if (first) navigate(routes.note(first.id));
                })
                .catch((e: unknown) => toast('error', errorText(e)))
            }
          >
            <Upload size={15} />
          </button>
        </div>
        <ul className="min-h-0 flex-1 overflow-y-auto px-2 pb-3" data-testid="notes-list">
          {docs.loading && !docs.data && (
            <li className="p-2">
              <Spinner />
            </li>
          )}
          {docs.data?.map((d) => (
            <li key={d.id}>
              <button
                type="button"
                onClick={() => navigate(routes.note(d.id))}
                className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm ${d.id === docId ? 'bg-brand-100 text-brand-800 dark:bg-brand-500/15 dark:text-brand-100' : 'hover:bg-slate-100 dark:hover:bg-slate-800'}`}
                title={d.relPath}
              >
                <FileTypeBadge type={d.fileType} />
                <span className="truncate">{d.title}</span>
              </button>
            </li>
          ))}
          {docs.data?.length === 0 && <li className="p-3 text-sm text-slate-500">No documents yet. Add a folder in Settings or load the sample vault.</li>}
        </ul>
      </aside>
      <div className="min-w-0 flex-1">
        {docId ? (
          <NoteDetail key={docId} docId={docId} chunkId={chunkId} heading={heading} />
        ) : (
          <Empty title="Select a note" icon={<FileText size={28} className="text-slate-300" />}>
            Pick a document on the left, press Ctrl+K, or drop files anywhere in the window.
          </Empty>
        )}
      </div>
    </div>
  );
}

function fileBaseName(d: DocDetail): string {
  const file = d.relPath.split('/').pop() ?? d.title;
  return d.ext && file.toLowerCase().endsWith(d.ext) ? file.slice(0, -d.ext.length) : file;
}

export function NoteDetail({ docId, chunkId, heading }: { docId: string; chunkId: string | null; heading: string | null }) {
  const [detail, setDetail] = useState<DocDetail | null>(null);
  const [content, setContent] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<SaveState>('idle');
  const [mode, setMode] = useState<ViewMode>('split');
  const [metaVersion, setMetaVersion] = useState(0);
  const [dialog, setDialog] = useState<'rename' | 'trash' | null>(null);
  const [pendingNav, setPendingNav] = useState<string | null>(null);
  const editor = useRef<MarkdownEditorHandle | null>(null);
  const preview = useRef<HTMLDivElement | null>(null);
  const toast = useAppStore((s) => s.toast);
  const bumpDocs = useAppStore((s) => s.bumpDocs);
  const editorSettings = useAppStore((s) => s.settings?.editor) ?? DEFAULT_EDITOR;
  const suggestions = useIpc('docs.suggest', undefined, String(metaVersion));
  const backlinks = useIpc('docs.backlinks', { id: docId }, `${docId}|${metaVersion}`);
  const related = useIpc('docs.related', { id: docId, limit: 8 }, `${docId}|${metaVersion}`);
  const dirty = detail !== null && detail.editable && content !== detail.content;

  // Refs so timers and unmount handlers see the latest values.
  const latest = useRef({ content, detail, dirty, autoSave: editorSettings.autoSave });
  latest.current = { content, detail, dirty, autoSave: editorSettings.autoSave };
  const inFlight = useRef<Promise<boolean> | null>(null);

  const load = useCallback(() => {
    invoke('docs.get', { id: docId })
      .then((d) => {
        setDetail(d);
        setContent(d.content);
        setError(null);
        if (d.fileType !== 'markdown') setMode(d.fileType === 'docx' ? 'preview' : 'edit');
      })
      .catch((e: unknown) => setError(errorText(e)));
  }, [docId]);

  useEffect(load, [load]);

  /** Writes the current text; resolves true on success. Concurrent calls share one write. */
  const persist = useCallback(
    async (kind: 'manual' | 'auto'): Promise<boolean> => {
      if (inFlight.current) await inFlight.current;
      const { detail: d, content: text } = latest.current;
      if (!d?.editable || text === d.content) return true;
      const run = (async () => {
        setSaveState('saving');
        try {
          await invoke('docs.save', { id: docId, content: text });
          setDetail((cur) => (cur ? { ...cur, content: text } : cur));
          setSaveState('saved');
          setMetaVersion((v) => v + 1);
          bumpDocs();
          if (kind === 'manual') toast('success', 'Saved and re-indexed');
          return true;
        } catch (e) {
          setSaveState('error');
          toast('error', `Save failed: ${errorText(e)}`);
          return false;
        }
      })();
      inFlight.current = run;
      try {
        return await run;
      } finally {
        if (inFlight.current === run) inFlight.current = null;
      }
    },
    [docId, toast, bumpDocs],
  );

  // Debounced auto-save.
  useEffect(() => {
    if (!editorSettings.autoSave || !dirty) return;
    setSaveState('pending');
    const t = setTimeout(() => void persist('auto'), editorSettings.autoSaveDelayMs);
    return () => clearTimeout(t);
  }, [content, dirty, editorSettings.autoSave, editorSettings.autoSaveDelayMs, persist]);

  // Leaving the note with auto-save on flushes the pending edit instead of dropping it.
  useEffect(
    () => () => {
      const { dirty: isDirty, autoSave, content: text, detail: d } = latest.current;
      if (isDirty && autoSave && d) void invoke('docs.save', { id: d.id, content: text }).catch(() => undefined);
    },
    [],
  );

  // Auto-save off: ask before navigating away from unsaved changes.
  useEffect(() => {
    if (!dirty || editorSettings.autoSave) return;
    return setNavigationGuard((to) => {
      setPendingNav(to);
      return false;
    });
  }, [dirty, editorSettings.autoSave]);

  useEvent('docs.changed', (e) => {
    if (e.removed.includes(docId)) setError('This document was deleted or moved on disk.');
    else if (e.docIds.includes(docId) && !latest.current.dirty && saveState !== 'saving') {
      load();
      setMetaVersion((v) => v + 1);
    } else if (e.docIds.length) setMetaVersion((v) => v + 1);
  });

  // Highlight the chunk that a search result or citation pointed at.
  useEffect(() => {
    if (!chunkId || !detail) return;
    let cancelled = false;
    invoke('chunks.get', { id: chunkId })
      .then((c) => {
        if (!cancelled && c.doc.id === docId && detail.editable) setTimeout(() => editor.current?.highlightRange(c.chunk.charStart, c.chunk.charEnd), 50);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
    // Only when the target chunk or the loaded document changes, not on every edit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chunkId, detail?.id, docId]);

  // [[Note#Heading]]: scroll the editor and the preview to the heading.
  useEffect(() => {
    if (!heading || !detail) return;
    const h = findHeading(detail.content, heading);
    if (!h) {
      toast('info', `Heading “${heading}” was not found in this note`);
      return;
    }
    const t = setTimeout(() => {
      if (detail.editable) editor.current?.revealOffset(h.start);
      const wanted = headingSlug(heading);
      const el = [...(preview.current?.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6') ?? [])].find((x) => headingSlug(x.textContent ?? '') === wanted);
      el?.scrollIntoView({ block: 'start' });
    }, 80);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [heading, detail?.id]);

  const openLink = useCallback(
    (target: string, linkHeading: string | null) => {
      if (!target) {
        // [[#Heading]] points into this note.
        if (linkHeading) navigate(routes.note(docId, undefined, linkHeading));
        return;
      }
      invoke('docs.resolveLink', { target })
        .then(async (doc) => {
          if (doc) navigate(routes.note(doc.id, undefined, linkHeading ?? undefined));
          else {
            const created = await invoke('docs.create', { title: target });
            toast('info', `Created new note “${target}” in the Inbox`);
            navigate(routes.note(created.id));
          }
        })
        .catch((e: unknown) => toast('error', errorText(e)));
    },
    [toast, docId],
  );

  const previewSource = useMemo(() => (detail?.fileType === 'markdown' || detail?.fileType === 'docx' ? splitFrontmatter(content).body : ''), [content, detail?.fileType]);

  if (error) {
    return (
      <div className="p-6">
        <ErrorNote message={error} />
      </div>
    );
  }
  if (!detail) {
    return (
      <div className="p-6">
        <Spinner label="Loading…" />
      </div>
    );
  }
  const isMd = detail.fileType === 'markdown';
  const isPdf = detail.fileType === 'pdf';
  const showEditor = detail.editable && (mode === 'edit' || mode === 'split');
  const showPreview = (isMd && (mode === 'preview' || mode === 'split')) || detail.fileType === 'docx';
  const statusText = dirty ? (editorSettings.autoSave ? 'Unsaved — auto-saving…' : 'Unsaved changes') : saveState === 'saving' ? 'Saving…' : saveState === 'saved' ? 'Saved' : saveState === 'error' ? 'Save failed' : '';

  return (
    <div className="flex h-full min-h-0">
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center gap-2 border-b border-slate-200 px-4 py-2 dark:border-slate-800">
          <FileTypeBadge type={detail.fileType} />
          <div className="min-w-0 flex-1">
            <h1 className="truncate font-semibold" data-testid="note-title">
              {detail.title}
              {dirty && (
                <span className="ml-1 text-brand-500" title="Unsaved changes">
                  ●
                </span>
              )}
            </h1>
            <p className="truncate text-xs text-slate-500">
              {detail.relPath} · {detail.wordCount} words · modified {formatDate(detail.mtimeMs)}
              {statusText && (
                <span className="ml-2" data-testid="save-status">
                  · {statusText}
                </span>
              )}
            </p>
          </div>
          {isMd && (
            <div className="flex rounded-md border border-slate-300 p-0.5 dark:border-slate-700" role="radiogroup" aria-label="Editor layout">
              {(
                [
                  ['edit', Pencil, 'Edit'],
                  ['split', Columns2, 'Split'],
                  ['preview', Eye, 'Preview'],
                ] as const
              ).map(([m, Icon, label]) => (
                <button key={m} type="button" role="radio" aria-checked={mode === m} aria-label={label} title={label} onClick={() => setMode(m)} className={`rounded px-2 py-1 ${mode === m ? 'bg-brand-600 text-white' : 'text-slate-500'}`}>
                  <Icon size={14} />
                </button>
              ))}
            </div>
          )}
          {detail.editable && !editorSettings.autoSave && (
            <button type="button" className="btn btn-primary" onClick={() => void persist('manual')} disabled={!dirty || saveState === 'saving'} title="Save (Ctrl+S)">
              <Save size={14} /> {saveState === 'saving' ? 'Saving…' : 'Save'}
            </button>
          )}
          <button type="button" className="btn" title="Rename" aria-label="Rename" onClick={() => setDialog('rename')}>
            <PencilLine size={14} />
          </button>
          <button type="button" className="btn" title="Move to Recycle Bin" aria-label="Move to Recycle Bin" onClick={() => setDialog('trash')}>
            <Trash2 size={14} />
          </button>
          <button type="button" className="btn" title="Reveal in file explorer" aria-label="Reveal in file explorer" onClick={() => invoke('docs.reveal', { id: docId }).catch((e: unknown) => toast('error', errorText(e)))}>
            <FolderOpen size={14} />
          </button>
          <button type="button" className="btn" title="Open with default app" aria-label="Open with default app" onClick={() => invoke('docs.openExternal', { id: docId }).catch((e: unknown) => toast('error', errorText(e)))}>
            <ExternalLink size={14} />
          </button>
        </header>
        {detail.warnings.length > 0 && <div className="border-b border-amber-200 bg-amber-50 px-4 py-1.5 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200">{detail.warnings.join(' · ')}</div>}
        <div className="flex min-h-0 flex-1">
          {showEditor && (
            <div className={`min-h-0 ${showPreview ? 'w-1/2 border-r border-slate-200 dark:border-slate-800' : 'flex-1'}`}>
              <MarkdownEditor
                ref={editor}
                value={content}
                onChange={setContent}
                onSave={() => void persist('manual')}
                language={isMd ? 'markdown' : detail.relPath}
                notes={suggestions.data?.notes ?? []}
                tags={suggestions.data?.tags ?? []}
                placeholder="Start writing… use [[ to link notes and # for tags"
              />
            </div>
          )}
          {showPreview && (
            <div ref={preview} className="selectable min-h-0 flex-1 overflow-y-auto px-8 py-6" data-testid="note-preview">
              <MarkdownPreview source={previewSource} onOpenLink={openLink} docId={docId} />
            </div>
          )}
          {isPdf && (
            <div className="selectable min-h-0 flex-1 overflow-y-auto bg-slate-100 px-8 py-6 dark:bg-slate-950" data-testid="pdf-pages">
              {(detail.pages ?? []).map((p) => (
                <section key={p.pageNumber} className="mx-auto mb-6 max-w-3xl rounded-md bg-white p-8 shadow-sm dark:bg-slate-900" id={`page-${p.pageNumber}`}>
                  <div className="mb-3 text-xs font-semibold text-slate-400">Page {p.pageNumber}</div>
                  <p className="font-serif text-[15px] leading-7 whitespace-pre-wrap">{p.text}</p>
                </section>
              ))}
            </div>
          )}
        </div>
      </div>
      <aside className="w-80 shrink-0 space-y-5 overflow-y-auto border-l border-slate-200 p-4 dark:border-slate-800" aria-label="Note details">
        {isMd && (
          <section>
            <h3 className="label">Properties</h3>
            <FrontmatterEditor content={content} onChange={setContent} />
          </section>
        )}
        {detail.tags.length > 0 && (
          <section>
            <h3 className="label">Tags</h3>
            <div className="flex flex-wrap gap-1">
              {detail.tags.map((t) => (
                <button key={t} type="button" className="chip hover:bg-brand-100" onClick={() => navigate(routes.searchTag(t))} data-testid="tag-chip">
                  #{t}
                </button>
              ))}
            </div>
          </section>
        )}
        <section data-testid="backlinks">
          <h3 className="label">Backlinks ({backlinks.data?.length ?? 0})</h3>
          {backlinks.data?.length === 0 && <p className="text-xs text-slate-400">No notes link here yet.</p>}
          <ul className="space-y-2">
            {backlinks.data?.map((b, i) => (
              <li key={`${b.docId}-${i}`}>
                <button type="button" className="w-full rounded-md border border-slate-200 p-2 text-left hover:border-brand-400 dark:border-slate-800" onClick={() => navigate(routes.note(b.docId))}>
                  <div className="text-sm font-medium">{b.title}</div>
                  <div className="line-clamp-2 text-xs text-slate-500">{b.context}</div>
                </button>
              </li>
            ))}
          </ul>
        </section>
        <section data-testid="related-notes">
          <h3 className="label">Related notes</h3>
          {related.data?.length === 0 && <p className="text-xs text-slate-400">No semantic neighbours found.</p>}
          <ul className="space-y-1">
            {related.data?.map((r) => (
              <li key={r.docId} className="flex items-center gap-1">
                <button type="button" className="min-w-0 flex-1 truncate rounded px-1.5 py-1 text-left text-sm hover:bg-slate-100 dark:hover:bg-slate-800" onClick={() => navigate(routes.note(r.docId))} title={r.relPath}>
                  {r.title}
                </button>
                <span className="font-mono text-[10px] text-slate-400">{r.score.toFixed(2)}</span>
                {detail.editable && isMd && (
                  <button
                    type="button"
                    className="btn btn-ghost p-1"
                    title={`Insert [[${r.title}]]`}
                    aria-label={`Insert link to ${r.title}`}
                    onClick={() => {
                      const name = r.relPath.split('/').pop()?.replace(/\.(md|markdown)$/i, '') ?? r.title;
                      const link = `[[${name}]]`;
                      if (mode === 'preview') setContent((c) => `${c.replace(/\s*$/, '')}\n\n${link}\n`);
                      else editor.current?.insertText(link);
                    }}
                  >
                    <Link2 size={13} />
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
      </aside>
      {dialog === 'rename' && (
        <RenameDialog
          detail={detail}
          backlinkCount={backlinks.data?.length ?? 0}
          onClose={() => setDialog(null)}
          onRename={async (newName, updateLinks) => {
            if (latest.current.dirty && !(await persist('auto'))) return;
            try {
              const r = await invoke('docs.rename', { id: docId, newName, updateLinks });
              setDialog(null);
              bumpDocs();
              toast('success', `Renamed to “${r.doc.relPath.split('/').pop() ?? r.doc.title}”${r.updatedLinks ? ` — updated ${r.updatedLinks} link(s) in ${r.updatedFiles} note(s)` : ''}`);
              if (r.linksSkipped) toast('info', r.linksSkipped);
              navigate(routes.note(r.doc.id), { force: true });
            } catch (e) {
              toast('error', errorText(e));
            }
          }}
        />
      )}
      {dialog === 'trash' && (
        <Dialog
          title="Move to Recycle Bin?"
          testId="trash-dialog"
          onClose={() => setDialog(null)}
          actions={
            <>
              <button type="button" className="btn" onClick={() => setDialog(null)}>
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-danger"
                data-autofocus
                onClick={() =>
                  invoke('docs.trash', { id: docId })
                    .then(() => {
                      setDialog(null);
                      bumpDocs();
                      toast('success', `Moved “${detail.title}” to the Recycle Bin`);
                      navigate('/notes', { force: true });
                    })
                    .catch((e: unknown) => toast('error', errorText(e)))
                }
              >
                <Trash2 size={14} /> Move to Recycle Bin
              </button>
            </>
          }
        >
          <p>
            <b>{detail.relPath}</b> will be moved to the Recycle Bin and removed from the index. You can restore it from the Recycle Bin.
          </p>
          {(backlinks.data?.length ?? 0) > 0 && <p className="text-amber-600">{backlinks.data?.length} note(s) link here; those links will become unresolved.</p>}
        </Dialog>
      )}
      {pendingNav !== null && (
        <Dialog
          title="Unsaved changes"
          testId="unsaved-dialog"
          onClose={() => setPendingNav(null)}
          actions={
            <>
              <button type="button" className="btn" onClick={() => setPendingNav(null)}>
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-danger"
                onClick={() => {
                  const to = pendingNav;
                  setPendingNav(null);
                  navigate(to, { force: true });
                }}
              >
                Discard
              </button>
              <button
                type="button"
                className="btn btn-primary"
                data-autofocus
                onClick={() => {
                  const to = pendingNav;
                  void persist('manual').then((ok) => {
                    if (!ok) return;
                    setPendingNav(null);
                    navigate(to, { force: true });
                  });
                }}
              >
                Save
              </button>
            </>
          }
        >
          <p>
            <b>{detail.title}</b> has changes that are not saved yet.
          </p>
        </Dialog>
      )}
    </div>
  );
}

function RenameDialog({ detail, backlinkCount, onClose, onRename }: { detail: DocDetail; backlinkCount: number; onClose: () => void; onRename: (newName: string, updateLinks: boolean) => Promise<void> }) {
  const [name, setName] = useState(fileBaseName(detail));
  const [updateLinks, setUpdateLinks] = useState(true);
  const [busy, setBusy] = useState(false);
  const unchanged = name.trim() === '' || name.trim() === fileBaseName(detail);
  const submit = (): void => {
    if (unchanged || busy) return;
    setBusy(true);
    void onRename(name.trim(), updateLinks).finally(() => setBusy(false));
  };
  return (
    <Dialog
      title="Rename"
      testId="rename-dialog"
      onClose={onClose}
      actions={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary" disabled={unchanged || busy} onClick={submit}>
            {busy ? 'Renaming…' : 'Rename'}
          </button>
        </>
      }
    >
      <label className="block">
        <span className="label">New name</span>
        <div className="flex items-center gap-1">
          <input
            className="input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                submit();
              }
            }}
            aria-label="New name"
          />
          <span className="text-slate-500">{detail.ext}</span>
        </div>
      </label>
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={updateLinks} onChange={(e) => setUpdateLinks(e.target.checked)} aria-label="Update links" />
        Update [[links]] to this file in other notes{backlinkCount ? ` (${backlinkCount} linking note${backlinkCount === 1 ? '' : 's'})` : ''}
      </label>
    </Dialog>
  );
}
