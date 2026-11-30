import { z } from 'zod';

/** Zod schemas for every DTO that crosses the IPC boundary. Types are inferred from them. */

export const fileTypeSchema = z.enum(['markdown', 'pdf', 'docx', 'code', 'text']);
export const searchModeSchema = z.enum(['hybrid', 'lexical', 'vector']);
export const providerKindSchema = z.enum(['mock', 'ollama', 'openai']);
export const themeSourceSchema = z.enum(['system', 'light', 'dark']);

const id = z.string().min(1).max(128);
const shortText = z.string().max(1000);

export const rootSchema = z.object({
  id: z.string(),
  path: z.string(),
  label: z.string(),
  kind: z.enum(['user', 'inbox', 'sample']),
  addedAt: z.number(),
  documentCount: z.number(),
});
export type RootDto = z.infer<typeof rootSchema>;

export const docSummarySchema = z.object({
  id: z.string(),
  rootId: z.string(),
  path: z.string(),
  relPath: z.string(),
  title: z.string(),
  fileType: fileTypeSchema,
  ext: z.string(),
  size: z.number(),
  mtimeMs: z.number(),
  tags: z.array(z.string()),
  wordCount: z.number(),
  pageCount: z.number().nullable(),
  indexedAt: z.number(),
});
export type DocSummary = z.infer<typeof docSummarySchema>;

export const pdfPageDtoSchema = z.object({ pageNumber: z.number(), text: z.string() });

export const docDetailSchema = docSummarySchema.extend({
  /** Full source for text formats; extracted Markdown for DOCX; joined page text for PDF. */
  content: z.string(),
  editable: z.boolean(),
  frontmatter: z.record(z.string(), z.unknown()),
  aliases: z.array(z.string()),
  pages: z.array(pdfPageDtoSchema).nullable(),
  warnings: z.array(z.string()),
  language: z.string().nullable(),
});
export type DocDetail = z.infer<typeof docDetailSchema>;

export const backlinkSchema = z.object({
  docId: z.string(),
  title: z.string(),
  relPath: z.string(),
  context: z.string(),
  alias: z.string().nullable(),
  heading: z.string().nullable(),
});
export type Backlink = z.infer<typeof backlinkSchema>;

export const relatedDocSchema = z.object({ docId: z.string(), title: z.string(), relPath: z.string(), score: z.number() });
export type RelatedDoc = z.infer<typeof relatedDocSchema>;

export const chunkDtoSchema = z.object({
  id: z.string(),
  docId: z.string(),
  ordinal: z.number(),
  text: z.string(),
  headingPath: z.string(),
  charStart: z.number(),
  charEnd: z.number(),
  pageStart: z.number().nullable(),
  pageEnd: z.number().nullable(),
  lineStart: z.number().nullable(),
  lineEnd: z.number().nullable(),
});
export type ChunkDto = z.infer<typeof chunkDtoSchema>;

export const chunkDetailSchema = z.object({
  chunk: chunkDtoSchema,
  doc: docSummarySchema,
  /** Text the chunk offsets refer to (full source or joined PDF pages). */
  sourceText: z.string(),
  /** Text of the cited page range (pageStart..pageEnd) for PDF chunks. */
  pageText: z.string().nullable(),
  /** Offset of `pageText` within `sourceText`, so chunk offsets can be mapped into it. */
  pageTextStart: z.number().nullable(),
});
export type ChunkDetail = z.infer<typeof chunkDetailSchema>;

export const searchFiltersSchema = z
  .object({
    fileTypes: z.array(fileTypeSchema).max(5).optional(),
    rootIds: z.array(id).max(100).optional(),
    tags: z.array(z.string().min(1).max(100)).max(50).optional(),
    docIds: z.array(id).max(500).optional(),
    modifiedAfter: z.number().int().nonnegative().optional(),
    modifiedBefore: z.number().int().nonnegative().optional(),
    frontmatter: z.record(z.string().min(1).max(100), z.string().max(500)).optional(),
  })
  .strict();
export type SearchFiltersDto = z.infer<typeof searchFiltersSchema>;

export const rrfWeightsSchema = z.object({
  k: z.number().min(1).max(1000),
  lexical: z.number().min(0).max(10),
  vector: z.number().min(0).max(10),
});

export const searchRequestSchema = z
  .object({
    query: z.string().max(2000),
    mode: searchModeSchema.default('hybrid'),
    filters: searchFiltersSchema.default({}),
    limit: z.number().int().min(1).max(100).default(20),
    weights: rrfWeightsSchema.optional(),
    prefix: z.boolean().default(false),
  })
  .strict();
export type SearchRequest = z.input<typeof searchRequestSchema>;

export const snippetPartSchema = z.object({ text: z.string(), hit: z.boolean() });
export type SnippetPart = z.infer<typeof snippetPartSchema>;

export const searchResultSchema = z.object({
  chunkId: z.string(),
  docId: z.string(),
  title: z.string(),
  relPath: z.string(),
  fileType: fileTypeSchema,
  headingPath: z.string(),
  pageStart: z.number().nullable(),
  lineStart: z.number().nullable(),
  snippet: z.array(snippetPartSchema),
  text: z.string(),
  tags: z.array(z.string()),
  lexicalRank: z.number().nullable(),
  vectorRank: z.number().nullable(),
  lexicalScore: z.number().nullable(),
  vectorScore: z.number().nullable(),
  rrfScore: z.number(),
});
export type SearchResultDto = z.infer<typeof searchResultSchema>;

export const searchResponseSchema = z.object({
  query: z.string(),
  mode: searchModeSchema,
  results: z.array(searchResultSchema),
  lexicalCount: z.number(),
  vectorCount: z.number(),
  tookMs: z.number(),
  ftsQuery: z.string().nullable(),
  vectorError: z.string().nullable(),
});
export type SearchResponse = z.infer<typeof searchResponseSchema>;

export const chatScopeSchema = z
  .object({
    kind: z.enum(['all', 'roots', 'tags', 'docs']),
    rootIds: z.array(id).max(100).default([]),
    tags: z.array(z.string().min(1).max(100)).max(50).default([]),
    docIds: z.array(id).max(200).default([]),
  })
  .strict();
export type ChatScope = z.infer<typeof chatScopeSchema>;

export const citationSchema = z.object({
  index: z.number(),
  chunkId: z.string(),
  docId: z.string(),
  title: z.string(),
  headingPath: z.string(),
  pageStart: z.number().nullable(),
  lineStart: z.number().nullable(),
  snippet: z.string(),
});
export type Citation = z.infer<typeof citationSchema>;

export const traceChunkSchema = z.object({
  index: z.number(),
  chunkId: z.string(),
  docId: z.string(),
  title: z.string(),
  headingPath: z.string(),
  lexicalRank: z.number().nullable(),
  vectorRank: z.number().nullable(),
  rrfScore: z.number(),
  vectorScore: z.number().nullable(),
});

export const retrievalTraceSchema = z.object({
  question: z.string(),
  searchQuery: z.string(),
  rewritten: z.boolean(),
  ftsQuery: z.string().nullable(),
  chunks: z.array(traceChunkSchema),
  strict: z.boolean(),
  llm: z.string(),
  embedding: z.string(),
  invalidCitations: z.array(z.number()),
  retrievalMs: z.number(),
  generationMs: z.number(),
  vectorError: z.string().nullable(),
  scope: chatScopeSchema,
});
export type RetrievalTrace = z.infer<typeof retrievalTraceSchema>;

export const messageSchema = z.object({
  id: z.string(),
  conversationId: z.string(),
  role: z.enum(['user', 'assistant']),
  content: z.string(),
  status: z.enum(['complete', 'streaming', 'stopped', 'error']),
  citations: z.array(citationSchema),
  trace: retrievalTraceSchema.nullable(),
  createdAt: z.number(),
});
export type MessageDto = z.infer<typeof messageSchema>;

export const conversationSchema = z.object({
  id: z.string(),
  title: z.string(),
  scope: chatScopeSchema,
  createdAt: z.number(),
  updatedAt: z.number(),
  messageCount: z.number(),
});
export type ConversationDto = z.infer<typeof conversationSchema>;

export const conversationDetailSchema = conversationSchema.extend({ messages: z.array(messageSchema) });
export type ConversationDetail = z.infer<typeof conversationDetailSchema>;

export const chatStreamEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('token'), streamId: z.string(), messageId: z.string(), token: z.string() }),
  z.object({ type: z.literal('trace'), streamId: z.string(), messageId: z.string(), trace: retrievalTraceSchema }),
  z.object({ type: z.literal('done'), streamId: z.string(), messageId: z.string(), message: messageSchema }),
  z.object({ type: z.literal('error'), streamId: z.string(), messageId: z.string(), error: z.string(), message: messageSchema.nullable() }),
]);
export type ChatStreamEvent = z.infer<typeof chatStreamEventSchema>;

export const graphNodeSchema = z.object({
  id: z.string(),
  title: z.string(),
  rootId: z.string(),
  relPath: z.string(),
  fileType: z.string(),
  tags: z.array(z.string()),
  degree: z.number(),
  linkDegree: z.number(),
  orphan: z.boolean(),
});
export const graphEdgeSchema = z.object({ source: z.string(), target: z.string(), kind: z.enum(['link', 'semantic']), weight: z.number() });
export const graphDataSchema = z.object({ nodes: z.array(graphNodeSchema), edges: z.array(graphEdgeSchema) });
export type GraphDataDto = z.infer<typeof graphDataSchema>;

export const jobDtoSchema = z.object({
  id: z.number(),
  kind: z.enum(['index', 'remove']),
  path: z.string(),
  rootId: z.string(),
  status: z.enum(['pending', 'running', 'completed', 'failed']),
  attempts: z.number(),
  maxAttempts: z.number(),
  nextRunAt: z.number(),
  lastError: z.string().nullable(),
  updatedAt: z.number(),
});
export type JobDto = z.infer<typeof jobDtoSchema>;

export const indexStatusSchema = z.object({
  paused: z.boolean(),
  counts: z.object({ pending: z.number(), running: z.number(), completed: z.number(), failed: z.number() }),
  running: z.array(jobDtoSchema),
  failed: z.array(jobDtoSchema),
  recent: z.array(jobDtoSchema),
  metrics: z.object({
    documents: z.number(),
    chunks: z.number(),
    vectors: z.number(),
    vectorDimensions: z.number().nullable(),
    mismatchedVectors: z.number(),
    links: z.number(),
    tags: z.number(),
    dbBytes: z.number(),
    embeddingSignature: z.string().nullable(),
    byType: z.record(z.string(), z.number()),
  }),
  watcher: z.object({ roots: z.number(), active: z.boolean() }),
});
export type IndexStatus = z.infer<typeof indexStatusSchema>;

export const indexProgressSchema = z.object({
  counts: indexStatusSchema.shape.counts,
  paused: z.boolean(),
  lastEvent: z
    .object({ kind: z.enum(['started', 'completed', 'failed', 'retry', 'skipped']), path: z.string(), error: z.string().nullable() })
    .nullable(),
});
export type IndexProgress = z.infer<typeof indexProgressSchema>;

export const providerSettingsSchema = z.object({
  provider: providerKindSchema,
  ollamaBaseUrl: z.string(),
  openaiBaseUrl: z.string(),
  embeddingModel: z.string(),
  chatModel: z.string(),
  hasApiKey: z.boolean(),
  apiKeyMasked: z.string().nullable(),
});

export const publicSettingsSchema = z.object({
  embedding: providerSettingsSchema,
  llm: providerSettingsSchema,
  chunking: z.object({ maxChars: z.number(), codeMaxLines: z.number(), codeOverlapLines: z.number() }),
  rrf: rrfWeightsSchema,
  search: z.object({ candidatePool: z.number(), chatTopK: z.number() }),
  chat: z.object({ strictDefault: z.boolean(), queryRewrite: z.boolean(), maxChunksPerDoc: z.number() }),
  editor: z.object({ autoSave: z.boolean(), autoSaveDelayMs: z.number() }),
  graph: z.object({ semanticThreshold: z.number(), maxNeighbors: z.number() }),
  queue: z.object({ concurrency: z.number(), maxAttempts: z.number() }),
  shortcut: z.string(),
  shortcutError: z.string().nullable(),
  theme: themeSourceSchema,
  closeToTray: z.boolean(),
  secretStorage: z.object({ available: z.boolean(), backend: z.string() }),
});
export type PublicSettings = z.infer<typeof publicSettingsSchema>;

const url = z
  .string()
  .max(500)
  .refine((v) => /^https?:\/\/[^\s]+$/i.test(v), 'Must be an http(s) URL');

const providerPatchSchema = z
  .object({
    provider: providerKindSchema.optional(),
    ollamaBaseUrl: url.optional(),
    openaiBaseUrl: url.optional(),
    embeddingModel: z.string().min(1).max(200).optional(),
    chatModel: z.string().min(1).max(200).optional(),
    /** New API key; empty string clears it. */
    apiKey: z.string().max(500).optional(),
  })
  .strict();

export const settingsPatchSchema = z
  .object({
    embedding: providerPatchSchema.optional(),
    llm: providerPatchSchema.optional(),
    chunking: z
      .object({
        maxChars: z.number().int().min(200).max(8000).optional(),
        codeMaxLines: z.number().int().min(5).max(400).optional(),
        codeOverlapLines: z.number().int().min(0).max(100).optional(),
      })
      .strict()
      .optional(),
    rrf: rrfWeightsSchema.partial().strict().optional(),
    search: z.object({ candidatePool: z.number().int().min(5).max(500).optional(), chatTopK: z.number().int().min(1).max(20).optional() }).strict().optional(),
    chat: z.object({ strictDefault: z.boolean().optional(), queryRewrite: z.boolean().optional(), maxChunksPerDoc: z.number().int().min(1).max(20).optional() }).strict().optional(),
    editor: z.object({ autoSave: z.boolean().optional(), autoSaveDelayMs: z.number().int().min(300).max(60_000).optional() }).strict().optional(),
    graph: z.object({ semanticThreshold: z.number().min(0).max(1).optional(), maxNeighbors: z.number().int().min(1).max(20).optional() }).strict().optional(),
    queue: z.object({ concurrency: z.number().int().min(1).max(8).optional(), maxAttempts: z.number().int().min(1).max(10).optional() }).strict().optional(),
    shortcut: z.string().min(3).max(60).regex(/^[A-Za-z0-9+]+$/).optional(),
    theme: themeSourceSchema.optional(),
    closeToTray: z.boolean().optional(),
  })
  .strict();
export type SettingsPatch = z.infer<typeof settingsPatchSchema>;

export const providerTestResultSchema = z.object({ ok: z.boolean(), message: z.string(), latencyMs: z.number() });
export type ProviderTestResult = z.infer<typeof providerTestResultSchema>;

export const metricSummarySchema = z.object({ recall5: z.number(), recall10: z.number(), mrr: z.number(), ndcg10: z.number() });
export const evalCaseResultSchema = metricSummarySchema.extend({ query: z.string(), expectedDocs: z.array(z.string()), retrieved: z.array(z.string()) });
export const evalReportSchema = z.object({
  datasetPath: z.string(),
  cases: z.number(),
  missingDocs: z.array(z.string()),
  modes: z.array(z.object({ mode: searchModeSchema, summary: metricSummarySchema, perCase: z.array(evalCaseResultSchema), tookMs: z.number() })),
  embedding: z.string(),
  ranAt: z.number(),
});
export type EvalReport = z.infer<typeof evalReportSchema>;

export const appInfoSchema = z.object({
  version: z.string(),
  platform: z.string(),
  userDataPath: z.string(),
  inboxPath: z.string(),
  firstRun: z.boolean(),
  sampleLoaded: z.boolean(),
  sampleDatasetPath: z.string().nullable(),
  sqliteVersion: z.string(),
  electronVersion: z.string(),
});
export type AppInfo = z.infer<typeof appInfoSchema>;

export const suggestionsSchema = z.object({
  notes: z.array(z.object({ id: z.string(), title: z.string(), aliases: z.array(z.string()), relPath: z.string() })),
  tags: z.array(z.object({ tag: z.string(), count: z.number() })),
});
export type Suggestions = z.infer<typeof suggestionsSchema>;

export const renameResultSchema = z.object({
  doc: docSummarySchema,
  updatedFiles: z.number(),
  updatedLinks: z.number(),
  linksSkipped: z.string().nullable(),
});
export type RenameResult = z.infer<typeof renameResultSchema>;

export const importResultSchema = z.object({
  opened: z.array(docSummarySchema),
  imported: z.array(docSummarySchema),
  rejected: z.array(z.object({ path: z.string(), reason: z.string() })),
});
export type ImportResult = z.infer<typeof importResultSchema>;

export const ollamaDetectionSchema = z.object({ running: z.boolean(), baseUrl: z.string(), models: z.array(z.string()), error: z.string().nullable() });
export type OllamaDetection = z.infer<typeof ollamaDetectionSchema>;

export const navigateEventSchema = z.object({ route: z.string() });

export { id as idSchema, shortText as shortTextSchema };
