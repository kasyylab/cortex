import type { ChatTurn } from '../domain/chat/rag';
import type { ChunkDraft, ChunkingOptions, ParsedDocument } from '../domain/types';

export interface Embedder {
  /** Identifies provider, model and dimensions; a change requires re-embedding. */
  readonly signature: string;
  readonly dimensions: number;
  embed(texts: string[], signal?: AbortSignal): Promise<Float32Array[]>;
}

export interface LlmStreamRequest {
  messages: ChatTurn[];
  signal: AbortSignal;
  temperature?: number;
}

export interface LlmClient {
  /** Human-readable "provider/model". */
  readonly label: string;
  stream(request: LlmStreamRequest): AsyncIterable<string>;
}

export interface ParseInput {
  path: string;
  fileName: string;
  ext: string;
  bytes: Uint8Array;
}

export interface DocumentParser {
  readonly fileType: ParsedDocument['fileType'];
  readonly extensions: readonly string[];
  parse(input: ParseInput): Promise<ParsedDocument>;
}

/** OS-backed secret encryption (async, matching Electron's non-blocking safeStorage API). */
export interface SecretStore {
  isAvailable(): Promise<boolean>;
  encrypt(plain: string): Promise<string>;
  decrypt(cipher: string): Promise<string>;
}

export type WatchEventKind = 'add' | 'change' | 'unlink' | 'unlinkDir';

export interface WatchEvent {
  kind: WatchEventKind;
  path: string;
  rootId: string;
}

export interface FileWatcher {
  watch(rootId: string, path: string): Promise<void>;
  unwatch(rootId: string): Promise<void>;
  close(): Promise<void>;
}

export interface Logger {
  debug(message: string, meta?: Record<string, unknown>): void;
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
  error(message: string, meta?: Record<string, unknown>): void;
}

export interface Clock {
  now(): number;
}

/** Serializable provider configuration passed to ingest workers. */
export interface EmbeddingProviderConfig {
  provider: 'mock' | 'ollama' | 'openai';
  baseUrl: string;
  model: string;
  apiKey: string | null;
  dimensions: number | null;
}

export interface IngestRequest {
  path: string;
  rootPath: string;
  /** Content hash currently stored for this path (null if not indexed). */
  knownHash: string | null;
  force: boolean;
  chunking: ChunkingOptions;
  embedding: EmbeddingProviderConfig;
}

export interface IngestedChunk extends ChunkDraft {
  embedding: Float32Array | null;
}

export type IngestResult =
  | { status: 'missing'; path: string }
  | { status: 'unchanged'; path: string; contentHash: string; size: number; mtimeMs: number }
  | {
      status: 'indexed';
      path: string;
      contentHash: string;
      size: number;
      mtimeMs: number;
      parsed: ParsedDocument;
      chunks: IngestedChunk[];
      docEmbedding: Float32Array | null;
      embeddingSignature: string;
    };

/** Runs the CPU-heavy part of ingestion (inline for tests, worker threads in the app). */
export interface IngestProcessor {
  process(request: IngestRequest): Promise<IngestResult>;
  close(): Promise<void>;
}
