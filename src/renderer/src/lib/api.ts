import { useCallback, useEffect, useRef, useState } from 'react';
import type { CortexApi, IpcChannel, IpcEventName, IpcEventPayload, IpcRequest, IpcResponse } from '../../../shared/ipc/contract';

/** The typed preload bridge. Tests install a fake implementation on window.cortexApi. */
export function api(): CortexApi {
  return window.cortexApi;
}

export function invoke<C extends IpcChannel>(channel: C, payload?: IpcRequest<C>): Promise<IpcResponse<C>> {
  return (api().invoke as (c: C, p?: IpcRequest<C>) => Promise<IpcResponse<C>>)(channel, payload);
}

export function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Subscribes to a main → renderer event for the component's lifetime. */
export function useEvent<E extends IpcEventName>(event: E, handler: (payload: IpcEventPayload<E>) => void): void {
  const ref = useRef(handler);
  useEffect(() => {
    ref.current = handler;
  });
  useEffect(() => api().on(event, (p) => ref.current(p)), [event]);
}

export interface AsyncState<T> {
  data: T | null;
  error: string | null;
  loading: boolean;
  reload: () => void;
  setData: (d: T | null) => void;
}

/** Loads data for an IPC call and re-runs when `key` changes. */
export function useIpc<C extends IpcChannel>(channel: C, payload: IpcRequest<C> | undefined, key: string | null = ''): AsyncState<IpcResponse<C>> {
  const [data, setData] = useState<IpcResponse<C> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(key !== null);
  const [tick, setTick] = useState(0);
  const payloadRef = useRef(payload);
  payloadRef.current = payload;
  useEffect(() => {
    if (key === null) return;
    let cancelled = false;
    setLoading(true);
    invoke(channel, payloadRef.current)
      .then((d) => {
        if (!cancelled) {
          setData(d);
          setError(null);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(errorText(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [channel, key, tick]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { data, error, loading, reload, setData };
}
