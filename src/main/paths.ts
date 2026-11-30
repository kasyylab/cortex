import { app } from 'electron';
import { existsSync } from 'node:fs';
import path from 'node:path';

/** Bundled resources live next to app.asar when packaged (extraResources), or in the repo in dev. */
export function resourcePath(...parts: string[]): string {
  // Unpackaged, the bundle lives in <repo>/out/main, so the repo root is two levels up.
  const base = app.isPackaged ? process.resourcesPath : path.resolve(import.meta.dirname, '..', '..');
  return path.join(base, ...parts);
}

export function sampleVaultSource(): string {
  return resourcePath('sample_vault');
}

export function iconPath(): string {
  const candidates = [resourcePath('resources', 'icon.png'), resourcePath('icon.png')];
  return candidates.find((p) => existsSync(p)) ?? (candidates[0] as string);
}

export function trayIconPath(): string {
  const candidates = [resourcePath('resources', 'tray.png')];
  return candidates.find((p) => existsSync(p)) ?? iconPath();
}

export const rendererDir = (): string => path.join(import.meta.dirname, '../renderer');
export const preloadPath = (): string => path.join(import.meta.dirname, '../preload/index.cjs');
