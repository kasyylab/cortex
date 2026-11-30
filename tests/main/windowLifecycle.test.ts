import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { decideMainWindowClose, initialHash, sendWhenLoaded, type NavigableContents } from '../../src/main/windowLifecycle';

describe('main window close behaviour (bug 1)', () => {
  it('quits when close-to-tray is off, even though the hidden spotlight window still exists', () => {
    expect(decideMainWindowClose({ quitting: false, closeToTray: false, trayAvailable: true })).toBe('quit');
  });

  it('quits when close-to-tray is on but no tray icon could be created (nothing to restore from)', () => {
    expect(decideMainWindowClose({ quitting: false, closeToTray: true, trayAvailable: false })).toBe('quit');
  });

  it('hides to the tray when enabled and available, and lets the window close while quitting', () => {
    expect(decideMainWindowClose({ quitting: false, closeToTray: true, trayAvailable: true })).toBe('hide');
    expect(decideMainWindowClose({ quitting: true, closeToTray: true, trayAvailable: true })).toBe('allow');
    expect(decideMainWindowClose({ quitting: true, closeToTray: false, trayAvailable: false })).toBe('allow');
  });
});

class FakeContents extends EventEmitter implements NavigableContents {
  loading = true;
  destroyed = false;
  sent: [string, unknown][] = [];
  isLoading(): boolean {
    return this.loading;
  }
  isDestroyed(): boolean {
    return this.destroyed;
  }
  send(channel: string, payload: unknown): void {
    this.sent.push([channel, payload]);
  }
  finishLoad(): void {
    this.loading = false;
    this.emit('did-finish-load');
  }
}

describe('navigation delivery to a (re)created window (bug 2)', () => {
  it('waits for did-finish-load before sending to a loading page', () => {
    const wc = new FakeContents();
    sendWhenLoaded(wc, 'cortex-event:nav.navigate', { route: '/notes/a' });
    expect(wc.sent).toEqual([]);
    wc.finishLoad();
    expect(wc.sent).toEqual([['cortex-event:nav.navigate', { route: '/notes/a' }]]);
  });

  it('sends immediately to a loaded page and never to a destroyed one', () => {
    const wc = new FakeContents();
    wc.loading = false;
    sendWhenLoaded(wc, 'x', 1);
    expect(wc.sent).toEqual([['x', 1]]);
    const gone = new FakeContents();
    sendWhenLoaded(gone, 'x', 1);
    gone.destroyed = true;
    gone.finishLoad();
    expect(gone.sent).toEqual([]);
  });

  it('builds the initial hash for a new window from the requested route', () => {
    expect(initialHash(undefined)).toBe('/');
    expect(initialHash('/notes/abc?heading=Intro')).toBe('/notes/abc?heading=Intro');
    expect(initialHash('chat')).toBe('/chat');
  });
});
