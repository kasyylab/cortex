import { BrowserWindow, Menu, app, globalShortcut, ipcMain, nativeTheme, shell } from 'electron';
import path from 'node:path';
import { ChokidarWatcher } from '../adapters/watcher/chokidarWatcher';
import { WorkerPoolProcessor } from '../adapters/workers/workerPool';
import { Cortex } from '../application/cortex';
import type { CortexEvents } from '../application/events';
import { createFileLogger } from '../application/logger';
import { EVENT_PREFIX, IPC_CHANNELS, IPC_PREFIX } from '../shared/ipc/contract';
import { handleAssetProtocol, registerAssetScheme } from './assetProtocol';
import { createDispatcher } from './ipc/dispatcher';
import { createHandlers } from './ipc/handlers';
import { sampleVaultSource } from './paths';
import { SafeStorageSecretStore } from './secretStore';
import { hardenSession, isTrustedRendererUrl } from './security';
import { CortexTray } from './tray';
import { createMainWindow, createSpotlightWindow, showSpotlight } from './windows';
import { decideMainWindowClose, sendWhenLoaded } from './windowLifecycle';
import ingestWorkerPath from './workers/ingestWorker?modulePath';

// Isolated profiles for E2E tests / portable use; must run before the app is ready.
if (process.env['CORTEX_USER_DATA']) app.setPath('userData', path.resolve(process.env['CORTEX_USER_DATA']));
app.setName('Cortex');
registerAssetScheme();
if (process.platform === 'win32') app.setAppUserModelId('dev.cortex.app');

// node:sqlite is stable enough for our use; keep its ExperimentalWarning out of user logs.
process.removeAllListeners('warning');
process.on('warning', (w) => {
  if (w.name !== 'ExperimentalWarning') console.warn(w);
});

let cortex: Cortex | null = null;
let mainWindow: BrowserWindow | null = null;
let spotlightWindow: BrowserWindow | null = null;
let tray: CortexTray | null = null;
let trayAvailable = false;
let quitting = false;
let closed = false;

function showMain(route?: string): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    // A new window starts directly on the requested route (no event that could arrive too early).
    mainWindow = createMainWindowWithHandlers(route);
  } else if (route) {
    sendWhenLoaded(mainWindow.webContents, `${EVENT_PREFIX}nav.navigate`, { route });
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function toggleSpotlight(): void {
  if (!spotlightWindow || spotlightWindow.isDestroyed()) spotlightWindow = createSpotlightWindow();
  if (spotlightWindow.isVisible() && spotlightWindow.isFocused()) spotlightWindow.hide();
  else showSpotlight(spotlightWindow);
}

function createMainWindowWithHandlers(route?: string): BrowserWindow {
  const win = createMainWindow(route);
  win.on('close', (event) => {
    const decision = decideMainWindowClose({ quitting, closeToTray: cortex?.settings.get().closeToTray ?? false, trayAvailable });
    if (decision === 'hide') {
      event.preventDefault();
      win.hide();
    } else if (decision === 'quit') {
      quitting = true;
      app.quit();
    }
  });
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null;
  });
  return win;
}

function applyShortcut(): void {
  if (!cortex) return;
  globalShortcut.unregisterAll();
  const accelerator = cortex.settings.get().shortcut;
  let ok: boolean;
  try {
    ok = globalShortcut.register(accelerator, toggleSpotlight);
  } catch (err) {
    cortex.settings.shortcutError = `Invalid shortcut "${accelerator}": ${err instanceof Error ? err.message : String(err)}`;
    return;
  }
  cortex.settings.shortcutError = ok ? null : `"${accelerator}" is already used by another application`;
}

function forwardEvents(c: Cortex): void {
  const names: (keyof CortexEvents)[] = ['index.progress', 'docs.changed', 'chat.stream', 'settings.changed'];
  for (const name of names) {
    c.events.on(name, (payload) => {
      for (const win of BrowserWindow.getAllWindows()) if (!win.isDestroyed()) win.webContents.send(EVENT_PREFIX + name, payload);
      if (name === 'index.progress') tray?.refresh();
    });
  }
}

async function start(): Promise<void> {
  hardenSession();
  Menu.setApplicationMenu(null);
  const userData = app.getPath('userData');
  const logger = createFileLogger(path.join(userData, 'logs'));
  const secrets = new SafeStorageSecretStore();
  cortex = await Cortex.open({
    dataDir: userData,
    secretStore: secrets,
    secretBackend: secrets.backend,
    logger,
    // Pool size follows Settings → Parallel jobs (read lazily, so changes apply without restart).
    processor: new WorkerPoolProcessor(ingestWorkerPath, () => cortex?.settings.get().queue.concurrency ?? 2, logger),
    watcherFactory: (onEvent, supports) => new ChokidarWatcher(onEvent, supports, logger),
    trashItem: (filePath) => shell.trashItem(filePath),
  });
  handleAssetProtocol(() => cortex);
  nativeTheme.themeSource = cortex.settings.get().theme;
  forwardEvents(cortex);

  tray = new CortexTray({
    openMain: () => showMain(),
    openSpotlight: toggleSpotlight,
    togglePause: () => {
      if (!cortex) return;
      if (cortex.queue.paused) cortex.queue.resume();
      else cortex.queue.pause();
      tray?.refresh();
    },
    isPaused: () => cortex?.queue.paused ?? false,
    shortcut: () => cortex?.settings.get().shortcut ?? 'CommandOrControl+Shift+Space',
    quit: () => {
      quitting = true;
      app.quit();
    },
  });
  trayAvailable = tray.create();

  const dispatch = createDispatcher(
    createHandlers({
      cortex,
      mainWindow: () => mainWindow,
      hideSpotlight: () => spotlightWindow?.hide(),
      showMain,
      sampleVaultSource: sampleVaultSource(),
      applyShortcut,
      refreshTray: () => tray?.refresh(),
    }),
    { isTrustedSender: isTrustedRendererUrl, onError: (channel, err) => logger.warn('IPC handler failed', { channel, error: err instanceof Error ? err.message : String(err) }) },
  );
  for (const channel of IPC_CHANNELS) {
    ipcMain.handle(IPC_PREFIX + channel, (event, payload: unknown) => dispatch(channel, { senderId: event.sender.id, senderUrl: event.senderFrame?.url ?? null }, payload));
  }

  applyShortcut();
  mainWindow = createMainWindowWithHandlers();
  spotlightWindow = createSpotlightWindow();
  logger.info('Cortex started', { userData, electron: process.versions.electron });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => showMain());
  app.on('web-contents-created', (_e, contents) => {
    contents.on('will-attach-webview', (event) => event.preventDefault());
  });
  app
    .whenReady()
    .then(start)
    .catch((err: unknown) => {
      console.error('Cortex failed to start', err);
      app.exit(1);
    });
  app.on('activate', () => showMain());
  app.on('window-all-closed', () => {
    if (!tray || process.platform !== 'darwin') {
      quitting = true;
      app.quit();
    }
  });
  app.on('before-quit', (event) => {
    quitting = true;
    if (closed || !cortex) return;
    event.preventDefault();
    globalShortcut.unregisterAll();
    tray?.destroy();
    const c = cortex;
    void c
      .close()
      .catch((err: unknown) => console.error('Error while closing Cortex', err))
      .finally(() => {
        closed = true;
        app.quit();
      });
  });
}
