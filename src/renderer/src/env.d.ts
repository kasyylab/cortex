/// <reference types="vite/client" />
import type { CortexApi } from '../../shared/ipc/contract';

declare global {
  interface Window {
    cortexApi: CortexApi;
  }
}

export {};
