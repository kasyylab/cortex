import { app, session, shell, type WebContents } from 'electron';
import { pathToFileURL } from 'node:url';
import { rendererDir } from './paths';

const devServer = (): string | null => (!app.isPackaged && process.env['ELECTRON_RENDERER_URL'] ? process.env['ELECTRON_RENDERER_URL'] : null);

/** IPC is only accepted from Cortex's own renderer pages. */
export function isTrustedRendererUrl(url: string | null): boolean {
  if (!url) return false;
  const dev = devServer();
  if (dev && url.startsWith(new URL(dev).origin + '/')) return true;
  const root = pathToFileURL(rendererDir()).href.replace(/\/?$/, '/');
  return url.startsWith(root);
}

/** Opens only http(s) links externally; everything else is dropped. */
export function openExternalSafely(url: string): void {
  try {
    const u = new URL(url);
    if (u.protocol === 'https:' || u.protocol === 'http:') void shell.openExternal(u.toString());
  } catch {
    // ignore malformed URLs
  }
}

/** Window-level hardening: no navigation, no popups, no webviews. */
export function hardenWebContents(contents: WebContents): void {
  contents.setWindowOpenHandler(({ url }) => {
    openExternalSafely(url);
    return { action: 'deny' };
  });
  contents.on('will-navigate', (event, url) => {
    if (!isTrustedRendererUrl(url)) {
      event.preventDefault();
      openExternalSafely(url);
    }
  });
  contents.on('will-attach-webview', (event) => event.preventDefault());
}

/** Session-level hardening: deny all permission requests (camera, geolocation, notifications...). */
export function hardenSession(): void {
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
}
