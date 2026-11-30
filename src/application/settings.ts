import { CortexError } from '../domain/errors';
import { DEFAULT_CHUNKING, DEFAULT_RRF, type ChunkingOptions, type RrfWeights } from '../domain/types';
import type { EmbeddingProviderConfig, SecretStore } from '../ports';
import type { LlmProviderConfig } from '../adapters/providers/factory';
import type { Store } from '../adapters/sqlite/store';
import type { PublicSettings, SettingsPatch } from '../shared/schemas';

export type ProviderKind = 'mock' | 'ollama' | 'openai';

export interface ProviderSettings {
  provider: ProviderKind;
  ollamaBaseUrl: string;
  openaiBaseUrl: string;
  embeddingModel: string;
  chatModel: string;
  /** safeStorage ciphertext (base64), never plaintext. */
  apiKeyCipher: string | null;
}

export interface Settings {
  embedding: ProviderSettings;
  llm: ProviderSettings;
  chunking: ChunkingOptions;
  rrf: RrfWeights;
  search: { candidatePool: number; chatTopK: number };
  chat: { strictDefault: boolean; queryRewrite: boolean; maxChunksPerDoc: number };
  editor: { autoSave: boolean; autoSaveDelayMs: number };
  graph: { semanticThreshold: number; maxNeighbors: number };
  queue: { concurrency: number; maxAttempts: number };
  shortcut: string;
  theme: 'system' | 'light' | 'dark';
  closeToTray: boolean;
  onboardingComplete: boolean;
}

export const DEFAULT_MODELS = {
  ollama: { embedding: 'nomic-embed-text', chat: 'qwen2.5:7b' },
  openai: { embedding: 'text-embedding-3-small', chat: 'gpt-4o-mini' },
} as const;

const defaultProvider = (): ProviderSettings => ({
  provider: 'mock',
  ollamaBaseUrl: 'http://127.0.0.1:11434',
  openaiBaseUrl: 'https://api.openai.com/v1',
  embeddingModel: DEFAULT_MODELS.ollama.embedding,
  chatModel: DEFAULT_MODELS.ollama.chat,
  apiKeyCipher: null,
});

export function defaultSettings(): Settings {
  return {
    embedding: defaultProvider(),
    llm: defaultProvider(),
    chunking: { ...DEFAULT_CHUNKING },
    rrf: { ...DEFAULT_RRF },
    search: { candidatePool: 50, chatTopK: 6 },
    chat: { strictDefault: true, queryRewrite: true, maxChunksPerDoc: 2 },
    editor: { autoSave: true, autoSaveDelayMs: 1500 },
    graph: { semanticThreshold: 0.55, maxNeighbors: 4 },
    queue: { concurrency: 2, maxAttempts: 4 },
    shortcut: 'CommandOrControl+Shift+Space',
    theme: 'system',
    closeToTray: true,
    onboardingComplete: false,
  };
}

const KEY = 'cortex.settings';

export function maskSecret(secret: string): string {
  if (secret.length <= 8) return '••••';
  return `${secret.slice(0, 3)}…${secret.slice(-4)}`;
}

function merge<T extends object>(base: T, patch: Partial<T> | undefined): T {
  if (!patch) return base;
  const out = { ...base };
  for (const [k, v] of Object.entries(patch)) if (v !== undefined) (out as Record<string, unknown>)[k] = v;
  return out;
}

export interface SettingsChange {
  settings: Settings;
  /** Embedding provider/model or chunking changed: every document must be re-chunked and re-embedded. */
  rebuildRequired: boolean;
  shortcutChanged: boolean;
  themeChanged: boolean;
}

/** Persists settings in SQLite; API keys are encrypted with the injected SecretStore. */
export class SettingsService {
  private cache: Settings | null = null;
  /** Decrypted API keys, kept in memory only (never persisted or sent to the renderer). */
  private readonly plainKeys: Record<'embedding' | 'llm', string | null> = { embedding: null, llm: null };
  private secretsAvailable = false;
  shortcutError: string | null = null;

  constructor(
    private readonly store: Store,
    private readonly secrets: SecretStore,
    private readonly secretBackend: string = 'os',
  ) {}

  /** Checks secret storage and decrypts stored keys into memory. Undecryptable keys are dropped. */
  async init(): Promise<void> {
    this.secretsAvailable = await this.secrets.isAvailable().catch(() => false);
    const s = this.get();
    for (const k of ['embedding', 'llm'] as const) {
      const cipher = s[k].apiKeyCipher;
      this.plainKeys[k] = cipher ? await this.secrets.decrypt(cipher).catch(() => null) : null;
    }
  }

  get(): Settings {
    if (!this.cache) {
      const saved = this.store.getSetting<Partial<Settings>>(KEY) ?? {};
      const d = defaultSettings();
      this.cache = {
        ...d,
        ...saved,
        embedding: merge(d.embedding, saved.embedding),
        llm: merge(d.llm, saved.llm),
        chunking: merge(d.chunking, saved.chunking),
        rrf: merge(d.rrf, saved.rrf),
        search: merge(d.search, saved.search),
        chat: merge(d.chat, saved.chat),
        editor: merge(d.editor, saved.editor),
        graph: merge(d.graph, saved.graph),
        queue: merge(d.queue, saved.queue),
      };
    }
    return this.cache;
  }

  private save(next: Settings): void {
    this.store.setSetting(KEY, next);
    this.cache = next;
  }

  setOnboardingComplete(): void {
    this.save({ ...this.get(), onboardingComplete: true });
  }

  private async applyProvider(current: ProviderSettings, patch: SettingsPatch['embedding']): Promise<{ next: ProviderSettings; key: string | null | undefined }> {
    if (!patch) return { next: current, key: undefined };
    const { apiKey, ...rest } = patch;
    const next = merge(current, rest);
    if (apiKey === undefined) return { next, key: undefined };
    if (apiKey === '') {
      next.apiKeyCipher = null;
      return { next, key: null };
    }
    if (!this.secretsAvailable) throw new CortexError('SECRET_STORAGE_UNAVAILABLE', 'OS secure storage is unavailable, so the API key cannot be stored safely.');
    next.apiKeyCipher = await this.secrets.encrypt(apiKey);
    return { next, key: apiKey };
  }

  async update(patch: SettingsPatch): Promise<SettingsChange> {
    const prev = this.get();
    const embedding = await this.applyProvider(prev.embedding, patch.embedding);
    const llm = await this.applyProvider(prev.llm, patch.llm);
    const next: Settings = {
      ...prev,
      embedding: embedding.next,
      llm: llm.next,
      chunking: merge(prev.chunking, patch.chunking),
      rrf: merge(prev.rrf, patch.rrf),
      search: merge(prev.search, patch.search),
      chat: merge(prev.chat, patch.chat),
      editor: merge(prev.editor, patch.editor),
      graph: merge(prev.graph, patch.graph),
      queue: merge(prev.queue, patch.queue),
      shortcut: patch.shortcut ?? prev.shortcut,
      theme: patch.theme ?? prev.theme,
      closeToTray: patch.closeToTray ?? prev.closeToTray,
    };
    if (next.chunking.codeOverlapLines >= next.chunking.codeMaxLines) {
      throw new CortexError('VALIDATION', 'Code overlap must be smaller than the code chunk size.');
    }
    this.save(next);
    if (embedding.key !== undefined) this.plainKeys.embedding = embedding.key;
    if (llm.key !== undefined) this.plainKeys.llm = llm.key;
    const embSig = (s: Settings): string => JSON.stringify([s.embedding.provider, s.embedding.provider === 'ollama' ? s.embedding.ollamaBaseUrl : s.embedding.provider === 'openai' ? s.embedding.openaiBaseUrl : '', s.embedding.provider === 'mock' ? '' : s.embedding.embeddingModel]);
    const chunkSig = (s: Settings): string => JSON.stringify(s.chunking);
    return {
      settings: next,
      rebuildRequired: embSig(prev) !== embSig(next) || chunkSig(prev) !== chunkSig(next),
      shortcutChanged: prev.shortcut !== next.shortcut,
      themeChanged: prev.theme !== next.theme,
    };
  }

  embeddingConfig(): EmbeddingProviderConfig {
    const e = this.get().embedding;
    return {
      provider: e.provider,
      baseUrl: e.provider === 'ollama' ? e.ollamaBaseUrl : e.openaiBaseUrl,
      model: e.embeddingModel,
      apiKey: e.provider === 'openai' ? this.plainKeys.embedding : null,
      dimensions: null,
    };
  }

  llmConfig(mockTokenDelayMs?: number): LlmProviderConfig {
    const l = this.get().llm;
    return {
      provider: l.provider,
      baseUrl: l.provider === 'ollama' ? l.ollamaBaseUrl : l.openaiBaseUrl,
      model: l.chatModel,
      apiKey: l.provider === 'openai' ? this.plainKeys.llm : null,
      mockTokenDelayMs,
    };
  }

  toPublic(): PublicSettings {
    const s = this.get();
    const pub = (p: ProviderSettings, key: string | null): PublicSettings['llm'] => {
      return {
        provider: p.provider,
        ollamaBaseUrl: p.ollamaBaseUrl,
        openaiBaseUrl: p.openaiBaseUrl,
        embeddingModel: p.embeddingModel,
        chatModel: p.chatModel,
        hasApiKey: key !== null,
        apiKeyMasked: key ? maskSecret(key) : null,
      };
    };
    return {
      embedding: pub(s.embedding, this.plainKeys.embedding),
      llm: pub(s.llm, this.plainKeys.llm),
      chunking: { ...s.chunking },
      rrf: { ...s.rrf },
      search: { ...s.search },
      chat: { ...s.chat },
      editor: { ...s.editor },
      graph: { ...s.graph },
      queue: { ...s.queue },
      shortcut: s.shortcut,
      shortcutError: this.shortcutError,
      theme: s.theme,
      closeToTray: s.closeToTray,
      secretStorage: { available: this.secretsAvailable, backend: this.secretsAvailable ? this.secretBackend : 'unavailable' },
    };
  }
}
