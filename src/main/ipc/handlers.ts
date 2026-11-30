import { app, clipboard, dialog, nativeTheme, shell, type BrowserWindow } from 'electron';
import { existsSync } from 'node:fs';
import path from 'node:path';
import type { Cortex } from '../../application/cortex';
import { defaultParsers } from '../../adapters/parsers/registry';
import { CortexError } from '../../domain/errors';
import type { IpcHandlers } from './dispatcher';

export interface HandlerContext {
  cortex: Cortex;
  mainWindow: () => BrowserWindow | null;
  hideSpotlight: () => void;
  showMain: (route?: string) => void;
  sampleVaultSource: string;
  applyShortcut: () => void;
  refreshTray: () => void;
}

/** Maps every IPC channel of the contract to Cortex services and Electron OS integrations. */
export function createHandlers(ctx: HandlerContext): IpcHandlers {
  const { cortex } = ctx;
  /** Dataset files the user explicitly picked in a native dialog this session. */
  const pickedDatasets = new Set<string>();

  const sampleRoot = (): string | null => cortex.roots.all().find((r) => r.kind === 'sample')?.path ?? null;
  const defaultDataset = (): string => {
    const loaded = sampleRoot();
    const candidate = loaded ? path.join(loaded, 'eval', 'retrieval.jsonl') : null;
    return candidate && existsSync(candidate) ? candidate : path.join(ctx.sampleVaultSource, 'eval', 'retrieval.jsonl');
  };
  const parentWindow = (): BrowserWindow | undefined => ctx.mainWindow() ?? undefined;
  const openDialog = async (options: Electron.OpenDialogOptions): Promise<string[]> => {
    const win = parentWindow();
    const res = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    return res.canceled ? [] : res.filePaths;
  };

  return {
    'app.getInfo': () => ({
      version: app.getVersion(),
      platform: process.platform,
      userDataPath: app.getPath('userData'),
      inboxPath: cortex.inboxDir,
      firstRun: !cortex.settings.get().onboardingComplete,
      sampleLoaded: sampleRoot() !== null,
      sampleDatasetPath: defaultDataset(),
      sqliteVersion: String(cortex.db.get<{ v: string }>('SELECT sqlite_version() AS v')?.v ?? ''),
      electronVersion: process.versions.electron ?? '',
    }),
    'app.completeOnboarding': () => cortex.settings.setOnboardingComplete(),

    'roots.list': () => cortex.roots.list(),
    'roots.add': async (payload) => {
      let target = payload?.path;
      if (!target) {
        const [picked] = await openDialog({ title: 'Choose a folder to watch', properties: ['openDirectory', 'createDirectory'] });
        if (!picked) return null;
        target = picked;
      }
      const root = await cortex.roots.add(target);
      return cortex.roots.list().find((r) => r.id === root.id) ?? null;
    },
    'roots.remove': async ({ id }) => {
      const root = cortex.store.getRoot(id);
      if (root?.kind === 'inbox') throw new CortexError('VALIDATION', 'The Inbox folder cannot be removed');
      await cortex.roots.remove(id);
    },
    'vault.loadSample': () => cortex.docs.loadSample(ctx.sampleVaultSource),

    'index.status': () => cortex.indexStatus(),
    'index.pause': () => {
      cortex.queue.pause();
      ctx.refreshTray();
    },
    'index.resume': () => {
      cortex.queue.resume();
      ctx.refreshTray();
    },
    'index.rebuild': async () => {
      await cortex.rebuild();
    },
    'index.retryFailed': ({ jobId }) => {
      cortex.queue.retryFailed(jobId);
    },

    'docs.list': (p) => cortex.docs.list(p),
    'docs.get': ({ id }) => cortex.docs.get(id),
    'docs.save': ({ id, content }) => cortex.docs.save(id, content),
    'docs.create': (p) => cortex.docs.create(p),
    'docs.backlinks': ({ id }) => cortex.graph.backlinks(id),
    'docs.related': ({ id, limit }) => cortex.graph.related(id, limit),
    'docs.suggest': () => cortex.docs.suggest(),
    'docs.reveal': ({ id }) => {
      shell.showItemInFolder(cortex.docs.safePathFor(id));
    },
    'docs.openExternal': async ({ id }) => {
      const error = await shell.openPath(cortex.docs.safePathFor(id));
      if (error) throw new CortexError('INTERNAL', `Could not open the file: ${error}`);
    },
    'docs.importPaths': ({ paths }) => cortex.docs.importPaths(paths),
    'docs.pickAndImport': async () => {
      const exts = defaultParsers.extensions().map((e) => e.replace(/^\./, ''));
      const files = await openDialog({ title: 'Import files into Cortex', properties: ['openFile', 'multiSelections'], filters: [{ name: 'Supported documents', extensions: exts }] });
      if (files.length === 0) return { opened: [], imported: [], rejected: [] };
      return cortex.docs.importPaths(files);
    },
    'docs.resolveLink': ({ target }) => cortex.docs.resolveLink(target),
    'docs.trash': ({ id }) => cortex.docs.trash(id),
    'docs.rename': ({ id, newName, updateLinks }) => cortex.docs.rename(id, newName, updateLinks),

    'chunks.get': ({ id }) => cortex.docs.chunk(id),
    'search.query': (p) => cortex.search.search(p),

    'chat.list': () => cortex.chat.list(),
    'chat.get': ({ id }) => cortex.chat.get(id),
    'chat.create': (p) => cortex.chat.create(p),
    'chat.delete': ({ id }) => cortex.chat.delete(id),
    'chat.setScope': ({ id, scope }) => cortex.chat.setScope(id, scope),
    'chat.send': (p) => cortex.chat.send(p),
    'chat.stop': ({ streamId }) => cortex.chat.stop(streamId),
    'chat.regenerate': (p) => cortex.chat.regenerate(p),
    'chat.saveAsNote': ({ messageId }) => cortex.saveAnswerAsNote(messageId),
    'clipboard.writeText': ({ text }) => clipboard.writeText(text),

    'graph.get': (p) => cortex.graph.graph(p),
    'clip.url': ({ url }) => cortex.docs.clip(url),
    'capture.quick': ({ text, title }) => cortex.docs.quickCapture(text, title),

    'settings.get': () => cortex.settings.toPublic(),
    'settings.update': async (patch) => {
      const before = cortex.settings.get();
      const pub = await cortex.updateSettings(patch);
      if (patch.shortcut && patch.shortcut !== before.shortcut) ctx.applyShortcut();
      if (patch.theme) nativeTheme.themeSource = patch.theme;
      ctx.refreshTray();
      // Re-read so a shortcut registration error is reflected immediately.
      return { ...pub, shortcutError: cortex.settings.shortcutError };
    },
    'settings.testProvider': ({ target }) => cortex.testProvider(target),
    'providers.detectOllama': ({ baseUrl }) => cortex.detectOllama(baseUrl),

    'eval.run': ({ datasetPath }) => {
      const dataset = datasetPath ?? defaultDataset();
      const allowed = dataset === defaultDataset() || pickedDatasets.has(dataset) || cortex.guard.isAllowed(dataset);
      if (!allowed) throw new CortexError('PATH_OUTSIDE_ROOT', 'Choose the dataset with the file picker or place it inside a watched folder');
      return cortex.evals.run(dataset);
    },
    'eval.pickDataset': async () => {
      const [file] = await openDialog({ title: 'Choose a retrieval benchmark (JSONL)', properties: ['openFile'], filters: [{ name: 'JSON Lines', extensions: ['jsonl', 'json', 'txt'] }] });
      if (!file) return null;
      pickedDatasets.add(file);
      return file;
    },

    'window.spotlight': ({ action, route }) => {
      ctx.hideSpotlight();
      if (action === 'openMain') ctx.showMain(route);
    },
    'theme.set': async ({ source }) => {
      nativeTheme.themeSource = source;
      await cortex.updateSettings({ theme: source });
    },
  };
}
