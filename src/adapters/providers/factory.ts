import type { Embedder, EmbeddingProviderConfig, LlmClient } from '../../ports';
import { MockEmbedder, MockLlm } from './mock';
import { OllamaEmbedder, OllamaLlm } from './ollama';
import { OpenAiEmbedder, OpenAiLlm } from './openai';

export function createEmbedder(config: EmbeddingProviderConfig): Embedder {
  switch (config.provider) {
    case 'mock':
      return new MockEmbedder();
    case 'ollama':
      return new OllamaEmbedder(config.baseUrl, config.model);
    case 'openai':
      return new OpenAiEmbedder(config.baseUrl, config.model, config.apiKey);
  }
}

export interface LlmProviderConfig {
  provider: 'mock' | 'ollama' | 'openai';
  baseUrl: string;
  model: string;
  apiKey: string | null;
  mockTokenDelayMs?: number;
}

export function createLlm(config: LlmProviderConfig): LlmClient {
  switch (config.provider) {
    case 'mock':
      return new MockLlm(config.mockTokenDelayMs);
    case 'ollama':
      return new OllamaLlm(config.baseUrl, config.model);
    case 'openai':
      return new OpenAiLlm(config.baseUrl, config.model, config.apiKey);
  }
}

/** Signature without instantiating (used to detect embedding model changes). */
export function embeddingSignature(config: EmbeddingProviderConfig): string {
  return createEmbedder(config).signature;
}
