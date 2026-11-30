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
  chat: { strictDefault: boolean; queryRewrite: boolean };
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
    chat: { strictDefault: true, queryRewrite: true },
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
  shortcutError: string | null = null;

  constructor(
    private readonly store: Store,
    private readonly secrets: SecretStore,
    private readonly secretBackend: string = secrets.available ? 'os' : 'unavailable',
  ) {}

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

  private applyProvider(current: ProviderSettings, patch: SettingsPatch['embedding']): ProviderSettings {
    if (!patch) return current;
    const { apiKey, ...rest } = patch;
    const next = merge(current, rest);
    if (apiKey !== undefined) {
      if (apiKey === '') next.apiKeyCipher = null;
      else {
        if (!this.secrets.available) throw new CortexError('SECRET_STORAGE_UNAVAILABLE', 'OS secure storage is unavailable, so the API key cannot be stored safely.');
        next.apiKeyCipher = this.secrets.encrypt(apiKey);
      }
    }
    return next;
  }

  update(patch: SettingsPatch): SettingsChange {
    const prev = this.get();
    const next: Settings = {
      ...prev,
      embedding: this.applyProvider(prev.embedding, patch.embedding),
      llm: this.applyProvider(prev.llm, patch.llm),
      chunking: merge(prev.chunking, patch.chunking),
      rrf: merge(prev.rrf, patch.rrf),
      search: merge(prev.search, patch.search),
      chat: merge(prev.chat, patch.chat),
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
    const embSig = (s: Settings): string => JSON.stringify([s.embedding.provider, s.embedding.provider === 'ollama' ? s.embedding.ollamaBaseUrl : s.embedding.provider === 'openai' ? s.embedding.openaiBaseUrl : '', s.embedding.provider === 'mock' ? '' : s.embedding.embeddingModel]);
    const chunkSig = (s: Settings): string => JSON.stringify(s.chunking);
    return {
      settings: next,
      rebuildRequired: embSig(prev) !== embSig(next) || chunkSig(prev) !== chunkSig(next),
      shortcutChanged: prev.shortcut !== next.shortcut,
      themeChanged: prev.theme !== next.theme,
    };
  }

  private decrypt(cipher: string | null): string | null {
    if (!cipher) return null;
    try {
      return this.secrets.decrypt(cipher);
    } catch {
      return null;
    }
  }

  embeddingConfig(): EmbeddingProviderConfig {
    const e = this.get().embedding;
    return {
      provider: e.provider,
      baseUrl: e.provider === 'ollama' ? e.ollamaBaseUrl : e.openaiBaseUrl,
      model: e.embeddingModel,
      apiKey: e.provider === 'openai' ? this.decrypt(e.apiKeyCipher) : null,
      dimensions: null,
    };
  }

  llmConfig(mockTokenDelayMs?: number): LlmProviderConfig {
    const l = this.get().llm;
    return {
      provider: l.provider,
      baseUrl: l.provider === 'ollama' ? l.ollamaBaseUrl : l.openaiBaseUrl,
      model: l.chatModel,
      apiKey: l.provider === 'openai' ? this.decrypt(l.apiKeyCipher) : null,
      mockTokenDelayMs,
    };
  }

  toPublic(): PublicSettings {
    const s = this.get();
    const pub = (p: ProviderSettings): PublicSettings['llm'] => {
      const key = this.decrypt(p.apiKeyCipher);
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
      embedding: pub(s.embedding),
      llm: pub(s.llm),
      chunking: { ...s.chunking },
      rrf: { ...s.rrf },
      search: { ...s.search },
      chat: { ...s.chat },
      graph: { ...s.graph },
      queue: { ...s.queue },
      shortcut: s.shortcut,
      shortcutError: this.shortcutError,
      theme: s.theme,
      closeToTray: s.closeToTray,
      secretStorage: { available: this.secrets.available, backend: this.secretBackend },
    };
  }
}
