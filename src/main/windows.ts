import { BrowserWindow, nativeTheme, screen } from 'electron';
import path from 'node:path';
import { iconPath, preloadPath, rendererDir } from './paths';
import { hardenWebContents } from './security';
import { initialHash, sendWhenLoaded } from './windowLifecycle';

const webPreferences = (): Electron.WebPreferences => ({
  preload: preloadPath(),
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: true,
  webSecurity: true,
  allowRunningInsecureContent: false,
  spellcheck: true,
});

async function load(win: BrowserWindow, hash: string): Promise<void> {
  const dev = process.env['ELECTRON_RENDERER_URL'];
  if (dev) await win.loadURL(`${dev}#${hash}`);
  else await win.loadFile(path.join(rendererDir(), 'index.html'), { hash });
}

export function createMainWindow(route?: string): BrowserWindow {
  const win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 960,
    minHeight: 600,
    show: false,
    title: 'Cortex',
    icon: iconPath(),
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#0b0f17' : '#ffffff',
    autoHideMenuBar: true,
    webPreferences: webPreferences(),
  });
  hardenWebContents(win.webContents);
  win.once('ready-to-show', () => win.show());
  void load(win, initialHash(route));
  return win;
}

/** Spotlight-style overlay: frameless, always on top, hidden when it loses focus. */
export function createSpotlightWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 720,
    height: 480,
    show: false,
    frame: false,
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    title: 'Cortex Spotlight',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#0b0f17' : '#ffffff',
    webPreferences: webPreferences(),
  });
  win.setAlwaysOnTop(true, 'floating');
  hardenWebContents(win.webContents);
  win.on('blur', () => {
    if (!win.webContents.isDevToolsOpened()) win.hide();
  });
  void load(win, '/spotlight');
  return win;
}

export function showSpotlight(win: BrowserWindow): void {
  const cursor = screen.getCursorScreenPoint();
  const display = screen.getDisplayNearestPoint(cursor);
  const [w = 720] = win.getSize();
  win.setPosition(Math.round(display.workArea.x + (display.workArea.width - w) / 2), Math.round(display.workArea.y + display.workArea.height * 0.18));
  win.show();
  win.focus();
  sendWhenLoaded(win.webContents, 'cortex-event:nav.navigate', { route: '/spotlight' });
}
