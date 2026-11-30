import { create } from 'zustand';
import type { AppInfo, IndexProgress, PublicSettings } from '../../../shared/schemas';

export interface Toast {
  id: number;
  kind: 'info' | 'success' | 'error';
  message: string;
}

interface AppState {
  info: AppInfo | null;
  settings: PublicSettings | null;
  progress: IndexProgress | null;
  paletteOpen: boolean;
  toasts: Toast[];
  docsVersion: number;
  setInfo: (info: AppInfo) => void;
  setSettings: (s: PublicSettings) => void;
  setProgress: (p: IndexProgress) => void;
  setPaletteOpen: (open: boolean) => void;
  bumpDocs: () => void;
  toast: (kind: Toast['kind'], message: string) => void;
  dismiss: (id: number) => void;
}

let nextToast = 1;

export const useAppStore = create<AppState>((set) => ({
  info: null,
  settings: null,
  progress: null,
  paletteOpen: false,
  toasts: [],
  docsVersion: 0,
  setInfo: (info) => set({ info }),
  setSettings: (settings) => set({ settings }),
  setProgress: (progress) => set({ progress }),
  setPaletteOpen: (paletteOpen) => set({ paletteOpen }),
  bumpDocs: () => set((s) => ({ docsVersion: s.docsVersion + 1 })),
  toast: (kind, message) => {
    const id = nextToast++;
    set((s) => ({ toasts: [...s.toasts.slice(-4), { id, kind, message }] }));
    setTimeout(() => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), kind === 'error' ? 8000 : 4000);
  },
  dismiss: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
}));
