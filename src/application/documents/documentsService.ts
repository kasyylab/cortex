import { copyFile, cp, mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { CortexError, isCortexError } from '../../domain/errors';
import { renameWikilinks } from '../../domain/markdown/links';
import { linkKeyForFileName } from '../../domain/text';
import { IMAGE_MIME, isLocalImageRef } from '../../shared/assetUrl';
import type { Root } from '../../domain/types';
import type { IngestProcessor, IngestRequest } from '../../ports';
import { writeFileAtomic, safeFileName } from '../../adapters/fs/atomicWrite';
import type { ParserRegistry } from '../../adapters/parsers/registry';
import type { DocRecord, DocWithTags, Store } from '../../adapters/sqlite/store';
import { clipUrl, clippingToMarkdown } from '../../adapters/web/clipper';
import type { SafeFetchOptions } from '../../adapters/web/safeFetch';
import type { ChunkDetail, DocDetail, DocSummary, ImportResult, RenameResult, RootDto, Suggestions } from '../../shared/schemas';
import type { EventBus } from '../events';
import type { IndexWriter } from '../ingest/indexWriter';
import type { PathGuard } from '../security/pathGuard';
import type { RootsService } from '../sync/roots';

export interface DocumentsDeps {
  store: Store;
  guard: PathGuard;
  roots: RootsService;
  writer: IndexWriter;
  processor: IngestProcessor;
  parsers: ParserRegistry;
  events: EventBus;
  buildRequest: (filePath: string, root: Root, force: boolean) => IngestRequest;
  inboxDir: string;
  dataDir: string;
  fetchOptions?: SafeFetchOptions;
  /** Moves a file to the OS Recycle Bin / Trash (Electron shell.trashItem in the app). */
  trashItem?: (filePath: string) => Promise<void>;
  now?: () => number;
}

const MAX_ASSET_BYTES = 50 * 1024 * 1024;

const EDITABLE = new Set(['markdown', 'code', 'text']);

export function toSummary(d: DocRecord, tags: string[]): DocSummary {
  return {
    id: d.id,
    rootId: d.rootId,
    path: d.path,
    relPath: d.relPath,
    title: d.title,
    fileType: d.fileType,
    ext: d.ext,
    size: d.size,
    mtimeMs: d.mtimeMs,
    tags,
    wordCount: d.wordCount,
    pageCount: d.pageCount,
    indexedAt: d.indexedAt,
  };
}

/** Reading, editing, creating, importing, and clipping documents — always through the PathGuard. */
export class DocumentsService {
  private readonly now: () => number;

  constructor(private readonly deps: DocumentsDeps) {
    this.now = deps.now ?? Date.now;
  }

  private summary(d: DocRecord | DocWithTags): DocSummary {
    const tags = 'tags' in d ? d.tags : (this.deps.store.tagsForDocs([d.id]).get(d.id) ?? []);
    return toSummary(d, tags);
  }

  private requireDoc(id: string): DocRecord {
    const d = this.deps.store.getDoc(id);
    if (!d) throw new CortexError('NOT_FOUND', 'Document not found (it may have been deleted or moved)');
    return d;
  }

  list(opts: { rootId?: string; query?: string; tag?: string; limit: number }): DocSummary[] {
    return this.deps.store.listDocs(opts).map((d) => this.summary(d));
  }

  async get(id: string): Promise<DocDetail> {
    const d = this.requireDoc(id);
    const { path: safePath } = this.deps.guard.check(d.path);
    let content: string;
    let pages: DocDetail['pages'] = null;
    if (d.fileType === 'pdf' || d.fileType === 'docx') {
      const extracted = this.deps.store.extracted(id);
      content = extracted.text ?? '';
      if (extracted.pages) pages = extracted.pages.map((p) => ({ pageNumber: p.pageNumber, text: content.slice(p.start, p.end) }));
    } else {
      try {
        content = await readFile(safePath, 'utf8');
      } catch {
        throw new CortexError('NOT_FOUND', 'The file no longer exists on disk');
      }
      if (content.startsWith('\uFEFF')) content = content.slice(1);
    }
    return {
      ...this.summary(d),
      content,
      editable: EDITABLE.has(d.fileType),
      frontmatter: d.frontmatter,
      aliases: this.deps.store.aliasesForDoc(id),
      pages,
      warnings: d.warnings,
      language: d.fileType === 'code' ? d.ext.replace(/^\./, '') : null,
    };
  }

  /** Indexes a single file immediately (used after saves, creates, imports, and clips). */
  async indexNow(filePath: string): Promise<DocSummary> {
    const { path: safePath, root } = this.deps.guard.check(filePath);
    const result = await this.deps.processor.process(this.deps.buildRequest(safePath, root, true));
    this.deps.writer.apply(result, root);
    const d = this.deps.store.getDocByPath(safePath);
    if (!d) throw new CortexError('PARSE_FAILED', 'The file could not be indexed');
    return this.summary(d);
  }

  async save(id: string, content: string): Promise<DocSummary> {
    const d = this.requireDoc(id);
    if (!EDITABLE.has(d.fileType)) throw new CortexError('VALIDATION', `${d.fileType.toUpperCase()} files are read-only in Cortex`);
    const { path: safePath } = this.deps.guard.check(d.path);
    await writeFileAtomic(safePath, content);
    return this.indexNow(safePath);
  }

  private inboxRoot(): Root {
    const inbox = this.deps.roots.all().find((r) => r.kind === 'inbox');
    if (!inbox) throw new CortexError('NOT_FOUND', 'Inbox folder is not registered');
    return inbox;
  }

  /** Picks `<dir>/<name><ext>`, then `<name> 2<ext>`, … so nothing is overwritten. */
  private uniquePath(dir: string, name: string, ext: string): string {
    let candidate = path.join(dir, `${name}${ext}`);
    for (let i = 2; existsSync(candidate); i++) candidate = path.join(dir, `${name} ${i}${ext}`);
    return candidate;
  }

  async create(input: { title: string; content?: string; rootId?: string }): Promise<DocSummary> {
    const root = input.rootId ? this.deps.store.getRoot(input.rootId) : this.inboxRoot();
    if (!root) throw new CortexError('NOT_FOUND', 'Folder not found');
    const target = this.uniquePath(root.path, safeFileName(input.title), '.md');
    this.deps.guard.check(target);
    await writeFile(target, input.content ?? `# ${input.title.trim()}\n\n`, { flag: 'wx' });
    return this.indexNow(target);
  }

  async quickCapture(text: string, title?: string): Promise<DocSummary> {
    const stamp = new Date(this.now());
    const iso = stamp.toISOString();
    const name = title?.trim() || `Quick note ${iso.slice(0, 10)} ${iso.slice(11, 16).replace(':', '')}`;
    const body = `---\ncaptured: ${iso}\ntags: [capture]\n---\n# ${name}\n\n${text.trim()}\n`;
    return this.create({ title: name, content: body });
  }

  async clip(url: string): Promise<DocSummary> {
    const article = await clipUrl(url, this.deps.fetchOptions);
    const inbox = this.inboxRoot();
    const target = this.uniquePath(inbox.path, safeFileName(article.title), '.md');
    this.deps.guard.check(target);
    await writeFile(target, clippingToMarkdown(article, new Date(this.now())), { flag: 'wx' });
    return this.indexNow(target);
  }

  /** Dropped/picked files: files inside a root are opened; others are copied into the Inbox. */
  async importPaths(paths: readonly string[]): Promise<ImportResult> {
    const result: ImportResult = { opened: [], imported: [], rejected: [] };
    for (const raw of paths) {
      let st;
      try {
        st = await stat(raw);
      } catch {
        result.rejected.push({ path: raw, reason: 'File not found' });
        continue;
      }
      if (st.isDirectory()) {
        result.rejected.push({ path: raw, reason: 'Folders are added under Settings → Watched folders' });
        continue;
      }
      const ext = path.extname(raw).toLowerCase();
      if (!this.deps.parsers.supports(ext)) {
        result.rejected.push({ path: raw, reason: `Unsupported file type ${ext || '(none)'}` });
        continue;
      }
      if (st.size > 200 * 1024 * 1024) {
        result.rejected.push({ path: raw, reason: 'File is larger than 200 MB' });
        continue;
      }
      try {
        if (this.deps.guard.isAllowed(raw)) {
          const { path: safePath } = this.deps.guard.check(raw);
          const existing = this.deps.store.getDocByPath(safePath);
          result.opened.push(existing ? this.summary(existing) : await this.indexNow(safePath));
        } else {
          const inbox = this.inboxRoot();
          const target = this.uniquePath(inbox.path, safeFileName(path.basename(raw, ext)), ext);
          await copyFile(raw, target);
          result.imported.push(await this.indexNow(target));
        }
      } catch (err) {
        result.rejected.push({ path: raw, reason: err instanceof Error ? err.message : String(err) });
      }
    }
    return result;
  }

  /** Copies the bundled sample vault into userData (once) and registers it as a root. */
  async loadSample(sourceDir: string): Promise<RootDto> {
    const existing = this.deps.roots.all().find((r) => r.kind === 'sample');
    if (existing) return this.deps.roots.list().find((r) => r.id === existing.id) as RootDto;
    const target = path.join(this.deps.dataDir, 'sample-vault');
    if (!existsSync(target)) {
      await mkdir(target, { recursive: true });
      await cp(sourceDir, target, { recursive: true, errorOnExist: false, force: false });
    }
    const root = await this.deps.roots.add(target, 'sample', 'Sample Vault');
    return this.deps.roots.list().find((r) => r.id === root.id) as RootDto;
  }

  suggest(): Suggestions {
    return { notes: this.deps.store.noteSuggestions(), tags: this.deps.store.tagCounts() };
  }

  findByPath(filePath: string): DocSummary | null {
    if (!this.deps.guard.isAllowed(filePath)) return null;
    const d = this.deps.store.getDocByPath(this.deps.guard.check(filePath).path);
    return d ? this.summary(d) : null;
  }

  /** Resolves `[[target]]` (file name or alias) to a document. */
  resolveLink(target: string): DocSummary | null {
    const d = this.deps.store.findDocByLinkKey(linkKeyForFileName(target));
    return d ? this.summary(d) : null;
  }

  async chunk(id: string): Promise<ChunkDetail> {
    const c = this.deps.store.getChunk(id);
    if (!c) throw new CortexError('NOT_FOUND', 'This source passage no longer exists (the document was re-indexed). Ask again to refresh citations.');
    const detail = await this.get(c.docId);
    let pageText: string | null = null;
    let pageTextStart: number | null = null;
    if (c.pageStart !== null) {
      // Every page the chunk spans, as one contiguous slice of the joined page text.
      const last = c.pageEnd ?? c.pageStart;
      const spans = (this.deps.store.extracted(c.docId).pages ?? []).filter((p) => p.pageNumber >= (c.pageStart ?? 0) && p.pageNumber <= last);
      const first = spans[0];
      const end = spans[spans.length - 1];
      if (first && end) {
        pageText = detail.content.slice(first.start, end.end);
        pageTextStart = first.start;
      }
    }
    const { seq: _seq, ...chunk } = c;
    return { chunk, doc: this.summary(this.requireDoc(c.docId)), sourceText: detail.content, pageText, pageTextStart };
  }

  /**
   * Moves a document to the Recycle Bin and removes it from the index immediately (the watcher's
   * unlink event then finds nothing left to do). Without an OS trash (CLI, tests) the file is moved
   * into `<dataDir>/Trash` so it is never deleted outright.
   */
  async trash(id: string): Promise<void> {
    const safePath = this.safePathFor(id);
    if (this.deps.trashItem) await this.deps.trashItem(safePath);
    else {
      const dir = path.join(this.deps.dataDir, 'Trash');
      await mkdir(dir, { recursive: true });
      await rename(safePath, path.join(dir, `${this.now()}-${path.basename(safePath)}`));
    }
    this.deps.writer.removePath(safePath);
  }

  /**
   * Renames a document in place (same folder, same extension) with an atomic rename. With
   * `updateLinks`, every `[[wikilink]]` that targets the old file name is rewritten across the
   * watched folders. Links are left alone when the old name is ambiguous (several files share it).
   */
  async rename(id: string, newName: string, updateLinks: boolean): Promise<RenameResult> {
    const d = this.requireDoc(id);
    const { path: oldPath } = this.deps.guard.check(d.path);
    const trimmed = newName.trim();
    const withoutExt = d.ext && trimmed.toLowerCase().endsWith(d.ext) ? trimmed.slice(0, -d.ext.length) : trimmed;
    if (withoutExt.trim() === '') throw new CortexError('VALIDATION', 'The new name cannot be empty');
    const base = safeFileName(withoutExt);
    const target = path.join(path.dirname(oldPath), `${base}${d.ext}`);
    if (target === oldPath) return { doc: this.summary(d), updatedFiles: 0, updatedLinks: 0, linksSkipped: null };
    this.deps.guard.check(target);
    const caseOnly = target.toLowerCase() === oldPath.toLowerCase();
    if (!caseOnly && existsSync(target)) throw new CortexError('CONFLICT', `A file named "${path.basename(target)}" already exists in this folder`);

    const oldKey = d.linkKey;
    const ambiguous = this.deps.store.countDocsWithLinkKey(oldKey) > 1;
    const sources = updateLinks && !ambiguous ? [...new Set(this.deps.store.backlinks(id).map((b) => b.sourceDocId))] : [];

    await rename(oldPath, target);
    this.deps.writer.removePath(oldPath);
    const doc = await this.indexNow(target);

    const isMarkdown = d.fileType === 'markdown';
    const newLinkName = isMarkdown ? base : `${base}${d.ext}`;
    let updatedFiles = 0;
    let updatedLinks = 0;
    for (const sourceId of sources) {
      const src = this.deps.store.getDoc(sourceId);
      if (!src || !EDITABLE.has(src.fileType)) continue;
      const { path: srcPath } = this.deps.guard.check(src.path);
      const before = await readFile(srcPath, 'utf8');
      const { text, count } = renameWikilinks(before, oldKey, newLinkName);
      if (count === 0) continue;
      await writeFileAtomic(srcPath, text);
      await this.indexNow(srcPath);
      updatedFiles++;
      updatedLinks += count;
    }
    const linksSkipped = updateLinks && ambiguous ? `Links were not updated because several files are named "${path.basename(oldPath)}"` : null;
    return { doc, updatedFiles, updatedLinks, linksSkipped };
  }

  /**
   * Resolves an image referenced by a note (`![alt](img/a.png)`, `![[a.png]]`) for the
   * cortex-asset:// protocol: relative to the note, then to its folder root; images only; always
   * inside an approved folder.
   */
  async resolveAsset(docId: string, src: string): Promise<{ path: string; mime: string }> {
    const d = this.requireDoc(docId);
    if (!isLocalImageRef(src)) throw new CortexError('VALIDATION', 'Not a local image reference');
    let ref = src.trim().split(/[?#]/)[0] ?? '';
    try {
      ref = decodeURIComponent(ref);
    } catch {
      // keep the raw reference
    }
    const mime = IMAGE_MIME[path.extname(ref).toLowerCase()];
    if (!mime) throw new CortexError('UNSUPPORTED_TYPE', 'Only image files can be embedded');
    const { path: notePath, root } = this.deps.guard.check(d.path);
    const candidates = path.isAbsolute(ref) ? [ref] : [path.resolve(path.dirname(notePath), ref), path.resolve(root.path, ref)];
    let lastError: unknown = new CortexError('NOT_FOUND', 'Image not found');
    for (const candidate of candidates) {
      try {
        const { path: safe } = this.deps.guard.check(candidate);
        const st = await stat(safe);
        if (!st.isFile()) continue;
        if (st.size > MAX_ASSET_BYTES) throw new CortexError('VALIDATION', 'Image is larger than 50 MB');
        return { path: safe, mime };
      } catch (err) {
        // An escape attempt is reported as such even if a later candidate is merely missing.
        if (isCortexError(lastError) && lastError.code === 'PATH_OUTSIDE_ROOT') continue;
        lastError = (err as NodeJS.ErrnoException).code === 'ENOENT' ? new CortexError('NOT_FOUND', 'Image not found') : err;
      }
    }
    throw lastError;
  }

  /** Canonical, guarded path for shell operations (reveal / open). */
  safePathFor(id: string): string {
    return this.deps.guard.check(this.requireDoc(id).path).path;
  }
}

