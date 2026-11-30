import { z } from 'zod';
import {
  appInfoSchema,
  backlinkSchema,
  chatScopeSchema,
  chatStreamEventSchema,
  chunkDetailSchema,
  conversationDetailSchema,
  conversationSchema,
  docDetailSchema,
  docSummarySchema,
  evalReportSchema,
  graphDataSchema,
  idSchema,
  importResultSchema,
  indexProgressSchema,
  indexStatusSchema,
  messageSchema,
  navigateEventSchema,
  ollamaDetectionSchema,
  providerTestResultSchema,
  publicSettingsSchema,
  relatedDocSchema,
  renameResultSchema,
  rootSchema,
  searchRequestSchema,
  searchResponseSchema,
  settingsPatchSchema,
  suggestionsSchema,
  themeSourceSchema,
} from '../schemas';

const none = z.undefined();
const byId = z.object({ id: idSchema }).strict();
const filePath = z.string().min(1).max(4096);

/**
 * The complete renderer → main contract. Every request is validated in preload and again in main.
 * Response schemas document (and type) what main returns.
 */
export const ipcContract = {
  'app.getInfo': { request: none, response: appInfoSchema },
  'app.completeOnboarding': { request: none, response: z.void() },

  'roots.list': { request: none, response: z.array(rootSchema) },
  /** Without `path`, a native folder picker is shown. Returns null if the user cancels. */
  'roots.add': { request: z.object({ path: filePath.optional() }).strict().optional(), response: rootSchema.nullable() },
  'roots.remove': { request: byId, response: z.void() },
  'vault.loadSample': { request: none, response: rootSchema },

  'index.status': { request: none, response: indexStatusSchema },
  'index.pause': { request: none, response: z.void() },
  'index.resume': { request: none, response: z.void() },
  'index.rebuild': { request: none, response: z.void() },
  'index.retryFailed': { request: z.object({ jobId: z.number().int().positive().optional() }).strict(), response: z.void() },

  'docs.list': {
    request: z
      .object({ rootId: idSchema.optional(), query: z.string().max(200).optional(), tag: z.string().min(1).max(100).optional(), limit: z.number().int().min(1).max(5000).default(500) })
      .strict(),
    response: z.array(docSummarySchema),
  },
  'docs.get': { request: byId, response: docDetailSchema },
  'docs.save': { request: z.object({ id: idSchema, content: z.string().max(10_000_000) }).strict(), response: docSummarySchema },
  'docs.create': {
    request: z.object({ title: z.string().min(1).max(200), content: z.string().max(10_000_000).optional(), rootId: idSchema.optional() }).strict(),
    response: docSummarySchema,
  },
  'docs.backlinks': { request: byId, response: z.array(backlinkSchema) },
  'docs.related': { request: z.object({ id: idSchema, limit: z.number().int().min(1).max(50).default(8) }).strict(), response: z.array(relatedDocSchema) },
  'docs.suggest': { request: none, response: suggestionsSchema },
  'docs.reveal': { request: byId, response: z.void() },
  'docs.openExternal': { request: byId, response: z.void() },
  'docs.importPaths': { request: z.object({ paths: z.array(filePath).min(1).max(200) }).strict(), response: importResultSchema },
  'docs.pickAndImport': { request: none, response: importResultSchema },
  /** Moves the file to the OS Recycle Bin and removes it from the index. */
  'docs.trash': { request: byId, response: z.void() },
  /** Renames in place (extension kept); optionally rewrites [[wikilinks]] to the old name. */
  'docs.rename': { request: z.object({ id: idSchema, newName: z.string().trim().min(1).max(200), updateLinks: z.boolean().default(true) }).strict(), response: renameResultSchema },
  'docs.resolveLink': { request: z.object({ target: z.string().min(1).max(500) }).strict(), response: docSummarySchema.nullable() },

  'chunks.get': { request: byId, response: chunkDetailSchema },

  'search.query': { request: searchRequestSchema, response: searchResponseSchema },

  'chat.list': { request: none, response: z.array(conversationSchema) },
  'chat.get': { request: byId, response: conversationDetailSchema },
  'chat.create': { request: z.object({ title: z.string().max(200).optional(), scope: chatScopeSchema.optional() }).strict(), response: conversationSchema },
  'chat.delete': { request: byId, response: z.void() },
  'chat.setScope': { request: z.object({ id: idSchema, scope: chatScopeSchema }).strict(), response: conversationSchema },
  'chat.send': {
    request: z.object({ conversationId: idSchema, text: z.string().trim().min(1).max(8000), strict: z.boolean() }).strict(),
    response: z.object({ streamId: z.string(), userMessage: messageSchema, assistantMessageId: z.string() }),
  },
  'chat.stop': { request: z.object({ streamId: idSchema }).strict(), response: z.void() },
  'chat.regenerate': { request: z.object({ messageId: idSchema, strict: z.boolean() }).strict(), response: z.object({ streamId: z.string(), assistantMessageId: z.string() }) },
  'chat.saveAsNote': { request: z.object({ messageId: idSchema }).strict(), response: docSummarySchema },
  /** Writes plain text to the OS clipboard (the sandboxed renderer has no clipboard permission). */
  'clipboard.writeText': { request: z.object({ text: z.string().max(2_000_000) }).strict(), response: z.void() },

  'graph.get': {
    request: z
      .object({
        rootIds: z.array(idSchema).max(100).optional(),
        tags: z.array(z.string().min(1).max(100)).max(50).optional(),
        threshold: z.number().min(0).max(1).optional(),
        includeSemantic: z.boolean().default(true),
      })
      .strict(),
    response: graphDataSchema,
  },

  'clip.url': { request: z.object({ url: z.string().min(1).max(2048) }).strict(), response: docSummarySchema },
  'capture.quick': { request: z.object({ text: z.string().trim().min(1).max(100_000), title: z.string().max(200).optional() }).strict(), response: docSummarySchema },

  'settings.get': { request: none, response: publicSettingsSchema },
  'settings.update': { request: settingsPatchSchema, response: publicSettingsSchema },
  'settings.testProvider': { request: z.object({ target: z.enum(['embedding', 'llm']) }).strict(), response: providerTestResultSchema },
  'providers.detectOllama': { request: z.object({ baseUrl: z.string().max(500).optional() }).strict(), response: ollamaDetectionSchema },

  'eval.run': { request: z.object({ datasetPath: filePath.optional() }).strict(), response: evalReportSchema },
  'eval.pickDataset': { request: none, response: z.string().nullable() },

  'window.spotlight': { request: z.object({ action: z.enum(['hide', 'openMain']), route: z.string().max(500).optional() }).strict(), response: z.void() },
  'theme.set': { request: z.object({ source: themeSourceSchema }).strict(), response: z.void() },
} as const;

export type IpcContract = typeof ipcContract;
export type IpcChannel = keyof IpcContract;
export type IpcRequest<C extends IpcChannel> = z.input<IpcContract[C]['request']>;
export type IpcParsedRequest<C extends IpcChannel> = z.output<IpcContract[C]['request']>;
export type IpcResponse<C extends IpcChannel> = z.output<IpcContract[C]['response']>;

export const IPC_CHANNELS = Object.keys(ipcContract) as IpcChannel[];

/** Main → renderer events. */
export const ipcEvents = {
  'index.progress': indexProgressSchema,
  'chat.stream': chatStreamEventSchema,
  'docs.changed': z.object({ docIds: z.array(z.string()), removed: z.array(z.string()) }),
  'nav.navigate': navigateEventSchema,
  'settings.changed': publicSettingsSchema,
} as const;

export type IpcEventName = keyof typeof ipcEvents;
export type IpcEventPayload<E extends IpcEventName> = z.infer<(typeof ipcEvents)[E]>;
export const IPC_EVENT_NAMES = Object.keys(ipcEvents) as IpcEventName[];

export interface IpcErrorShape {
  code: string;
  message: string;
}

export type IpcEnvelope<T> = { ok: true; data: T } | { ok: false; error: IpcErrorShape };

export const IPC_PREFIX = 'cortex:';
export const EVENT_PREFIX = 'cortex-event:';

/** The API exposed on window.cortexApi. */
export type CortexApi = {
  invoke<C extends IpcChannel>(channel: C, ...args: undefined extends IpcRequest<C> ? [payload?: IpcRequest<C>] : [payload: IpcRequest<C>]): Promise<IpcResponse<C>>;
  on<E extends IpcEventName>(event: E, listener: (payload: IpcEventPayload<E>) => void): () => void;
  /** Absolute path of a dropped File (Electron webUtils). */
  getPathForFile(file: File): string;
};

export class CortexIpcError extends Error {
  readonly code: string;

  constructor(error: IpcErrorShape) {
    super(error.message);
    this.name = 'CortexIpcError';
    this.code = error.code;
  }
}

/** Validates a request payload against the contract; used by preload and main. */
export function parseRequest<C extends IpcChannel>(channel: C, payload: unknown): IpcParsedRequest<C> {
  const schema: z.ZodType = ipcContract[channel].request;
  return schema.parse(payload) as IpcParsedRequest<C>;
}

export function isIpcChannel(value: string): value is IpcChannel {
  return Object.prototype.hasOwnProperty.call(ipcContract, value);
}
