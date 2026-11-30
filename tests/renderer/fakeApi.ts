import type { CortexApi, IpcChannel, IpcEventName, IpcEventPayload, IpcRequest, IpcResponse } from '../../src/shared/ipc/contract';
import { CortexIpcError, parseRequest } from '../../src/shared/ipc/contract';

export type FakeHandlers = { [C in IpcChannel]?: (payload: IpcRequest<C>) => IpcResponse<C> | Promise<IpcResponse<C>> };

export interface FakeApi {
  calls: { channel: IpcChannel; payload: unknown }[];
  emit<E extends IpcEventName>(event: E, payload: IpcEventPayload<E>): void;
}

/**
 * Test double for window.cortexApi. Requests are validated against the real IPC contract, so a
 * component sending an invalid payload fails the test exactly like the preload bridge would.
 */
export function installFakeApi(handlers: FakeHandlers): FakeApi {
  const calls: FakeApi['calls'] = [];
  const listeners = new Map<string, Set<(p: unknown) => void>>();
  const api: CortexApi = {
    invoke: (async (channel: IpcChannel, payload?: unknown) => {
      parseRequest(channel, payload);
      calls.push({ channel, payload });
      const h = handlers[channel] as ((p: unknown) => unknown) | undefined;
      if (!h) throw new CortexIpcError({ code: 'NOT_IMPLEMENTED', message: `No fake for ${channel}` });
      return await h(payload);
    }) as CortexApi['invoke'],
    on: ((event: IpcEventName, listener: (p: unknown) => void) => {
      const set = listeners.get(event) ?? new Set();
      set.add(listener);
      listeners.set(event, set);
      return () => set.delete(listener);
    }) as CortexApi['on'],
    getPathForFile: () => '',
  };
  Object.defineProperty(window, 'cortexApi', { value: api, configurable: true, writable: true });
  return {
    calls,
    emit(event, payload) {
      for (const l of listeners.get(event) ?? []) l(payload);
    },
  };
}
