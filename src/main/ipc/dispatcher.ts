import { ZodError } from 'zod';
import { isCortexError } from '../../domain/errors';
import { parseRequest, type IpcChannel, type IpcEnvelope, type IpcParsedRequest, type IpcResponse } from '../../shared/ipc/contract';

export interface IpcContext {
  senderId: number;
}

export type IpcHandlers = {
  [C in IpcChannel]: (payload: IpcParsedRequest<C>, ctx: IpcContext) => Promise<IpcResponse<C>> | IpcResponse<C>;
};

export interface DispatchEvent {
  senderId: number;
  senderUrl: string | null;
}

export interface DispatcherOptions {
  isTrustedSender: (url: string | null) => boolean;
  onError?: (channel: string, error: unknown) => void;
}

function redactMessage(message: string): string {
  return message.replace(/(sk-[A-Za-z0-9_-]{6})[A-Za-z0-9_-]+/g, '$1…').replace(/(Bearer\s+)[^\s]+/gi, '$1…');
}

/**
 * Electron-independent IPC dispatcher: verifies the sender frame, validates the payload with the
 * contract's Zod schema, runs the handler, and converts every outcome into an envelope.
 */
export function createDispatcher(handlers: IpcHandlers, opts: DispatcherOptions) {
  return async function dispatch<C extends IpcChannel>(channel: C, event: DispatchEvent, payload: unknown): Promise<IpcEnvelope<IpcResponse<C>>> {
    if (!opts.isTrustedSender(event.senderUrl)) {
      return { ok: false, error: { code: 'FORBIDDEN', message: 'Untrusted IPC sender' } };
    }
    let parsed: IpcParsedRequest<C>;
    try {
      parsed = parseRequest(channel, payload);
    } catch (err) {
      const message = err instanceof ZodError ? err.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ') : String(err);
      return { ok: false, error: { code: 'VALIDATION', message } };
    }
    try {
      const handler = handlers[channel] as (p: IpcParsedRequest<C>, ctx: IpcContext) => Promise<IpcResponse<C>> | IpcResponse<C>;
      const data = await handler(parsed, { senderId: event.senderId });
      return { ok: true, data };
    } catch (err) {
      opts.onError?.(channel, err);
      if (isCortexError(err)) return { ok: false, error: { code: err.code, message: redactMessage(err.message) } };
      if (err instanceof ZodError) return { ok: false, error: { code: 'VALIDATION', message: err.message } };
      const message = err instanceof Error ? err.message : String(err);
      return { ok: false, error: { code: 'INTERNAL', message: redactMessage(message) } };
    }
  };
}
