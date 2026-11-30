/**
 * Window lifecycle decisions, kept free of Electron imports so they can be unit tested.
 */

export type CloseDecision = 'allow' | 'hide' | 'quit';

/**
 * What to do when the user closes the main window.
 * - Already quitting: let it close.
 * - Close-to-tray enabled and a tray icon exists: hide (watchers keep running).
 * - Otherwise: quit the app. The hidden spotlight window would otherwise keep the process alive,
 *   because `window-all-closed` never fires while it exists.
 */
export function decideMainWindowClose(state: { quitting: boolean; closeToTray: boolean; trayAvailable: boolean }): CloseDecision {
  if (state.quitting) return 'allow';
  if (state.closeToTray && state.trayAvailable) return 'hide';
  return 'quit';
}

export interface NavigableContents {
  isLoading(): boolean;
  isDestroyed(): boolean;
  once(event: 'did-finish-load', listener: () => void): unknown;
  send(channel: string, payload: unknown): void;
}

/**
 * Sends an event to a renderer, waiting for the page to finish loading first. Events sent while a
 * page is still loading are dropped by Electron, which lost `nav.navigate` on a freshly created window.
 */
export function sendWhenLoaded(contents: NavigableContents, channel: string, payload: unknown): void {
  if (contents.isDestroyed()) return;
  if (contents.isLoading()) {
    contents.once('did-finish-load', () => {
      if (!contents.isDestroyed()) contents.send(channel, payload);
    });
    return;
  }
  contents.send(channel, payload);
}

/** Hash for the initial page load: renderer routes start with "/". */
export function initialHash(route: string | undefined): string {
  if (!route) return '/';
  return route.startsWith('/') ? route : `/${route}`;
}
