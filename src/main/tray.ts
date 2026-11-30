import { Menu, Tray, nativeImage } from 'electron';
import { trayIconPath } from './paths';

export interface TrayActions {
  openMain: () => void;
  openSpotlight: () => void;
  togglePause: () => void;
  isPaused: () => boolean;
  shortcut: () => string;
  quit: () => void;
}

/** System tray with Open / Quick Search / Pause-Resume / Quit; watchers keep running while hidden. */
export class CortexTray {
  private tray: Tray | null = null;

  constructor(private readonly actions: TrayActions) {}

  create(): boolean {
    try {
      const image = nativeImage.createFromPath(trayIconPath()).resize({ width: 16, height: 16 });
      this.tray = new Tray(image);
      this.tray.setToolTip('Cortex — second brain');
      this.tray.on('click', () => this.actions.openMain());
      this.refresh();
      return true;
    } catch {
      // Some Linux desktops have no tray; the app keeps working without it.
      this.tray = null;
      return false;
    }
  }

  refresh(): void {
    if (!this.tray) return;
    const paused = this.actions.isPaused();
    this.tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: 'Open Cortex', click: () => this.actions.openMain() },
        { label: `Quick Search / Capture  (${this.actions.shortcut().replace('CommandOrControl', process.platform === 'darwin' ? 'Cmd' : 'Ctrl')})`, click: () => this.actions.openSpotlight() },
        { type: 'separator' },
        { label: paused ? 'Resume Indexing' : 'Pause Indexing', click: () => this.actions.togglePause() },
        { type: 'separator' },
        { label: 'Quit Cortex', click: () => this.actions.quit() },
      ]),
    );
  }

  destroy(): void {
    this.tray?.destroy();
    this.tray = null;
  }
}
