import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron';
import {
  CortexIpcError,
  EVENT_PREFIX,
  IPC_EVENT_NAMES,
  IPC_PREFIX,
  isIpcChannel,
  parseRequest,
  type CortexApi,
  type IpcChannel,
  type IpcEnvelope,
  type IpcEventName,
  type IpcResponse,
} from '../shared/ipc/contract';

/**
 * The only bridge between the sandboxed renderer and main. Channel names and request payloads are
 * validated here (and again in main); raw ipcRenderer is never exposed.
 */
async function invoke<C extends IpcChannel>(channel: C, payload?: unknown): Promise<IpcResponse<C>> {
  if (!isIpcChannel(channel)) throw new CortexIpcError({ code: 'VALIDATION', message: `Unknown channel: ${String(channel)}` });
  let parsed: unknown;
  try {
    parsed = parseRequest(channel, payload);
  } catch (err) {
    throw new CortexIpcError({ code: 'VALIDATION', message: err instanceof Error ? err.message : String(err) });
  }
  const envelope = (await ipcRenderer.invoke(IPC_PREFIX + channel, parsed)) as IpcEnvelope<IpcResponse<C>>;
  if (!envelope.ok) throw new CortexIpcError(envelope.error);
  return envelope.data;
}

function on(event: IpcEventName, listener: (payload: never) => void): () => void {
  if (!IPC_EVENT_NAMES.includes(event)) throw new CortexIpcError({ code: 'VALIDATION', message: `Unknown event: ${String(event)}` });
  const wrapped = (_e: IpcRendererEvent, payload: unknown): void => listener(payload as never);
  ipcRenderer.on(EVENT_PREFIX + event, wrapped);
  return () => {
    ipcRenderer.removeListener(EVENT_PREFIX + event, wrapped);
  };
}

const api: CortexApi = {
  invoke: invoke,
  on: on,
  getPathForFile: (file: File) => webUtils.getPathForFile(file),
};

contextBridge.exposeInMainWorld('cortexApi', api);
