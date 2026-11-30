import type { ChunkDetail, DocSummary, PublicSettings, SearchResultDto } from '../../src/shared/schemas';

export const doc = (over: Partial<DocSummary> = {}): DocSummary => ({
  id: 'doc-1',
  rootId: 'root-1',
  path: '/vault/notes/Spaced Repetition.md',
  relPath: 'notes/Spaced Repetition.md',
  title: 'Spaced Repetition',
  fileType: 'markdown',
  ext: '.md',
  size: 100,
  mtimeMs: 0,
  tags: ['learning'],
  wordCount: 20,
  pageCount: null,
  indexedAt: 0,
  ...over,
});

export const hit = (over: Partial<SearchResultDto> = {}): SearchResultDto => ({
  chunkId: 'chunk-1',
  docId: 'doc-1',
  title: 'Forgetting Curve',
  relPath: 'notes/Forgetting Curve.md',
  fileType: 'markdown',
  headingPath: 'Forgetting Curve > The model',
  pageStart: null,
  lineStart: 3,
  snippet: [
    { text: 'Ebbinghaus measured the ', hit: false },
    { text: 'forgetting', hit: true },
    { text: ' curve.', hit: false },
  ],
  text: 'Ebbinghaus measured the forgetting curve.',
  tags: [],
  lexicalRank: 1,
  vectorRank: 2,
  lexicalScore: 3.2,
  vectorScore: 0.71,
  rrfScore: 1 / 61 + 1 / 62,
  ...over,
});

export const chunkDetail = (over: Partial<ChunkDetail> = {}): ChunkDetail => {
  const sourceText = '# Forgetting Curve\n\nIntro paragraph.\n\nEbbinghaus measured memory decay in 1885.\n\nLater paragraph.';
  const text = 'Ebbinghaus measured memory decay in 1885.';
  const start = sourceText.indexOf(text);
  return {
    chunk: { id: 'chunk-1', docId: 'doc-2', ordinal: 1, text, headingPath: 'Forgetting Curve > The model', charStart: start, charEnd: start + text.length, pageStart: null, pageEnd: null, lineStart: 5, lineEnd: 5 },
    doc: doc({ id: 'doc-2', title: 'Forgetting Curve', relPath: 'notes/Forgetting Curve.md' }),
    sourceText,
    pageText: null,
    pageTextStart: null,
    ...over,
  };
};

export const settings = (over: Partial<PublicSettings> = {}): PublicSettings => {
  const provider = { provider: 'mock' as const, ollamaBaseUrl: 'http://127.0.0.1:11434', openaiBaseUrl: 'https://api.openai.com/v1', embeddingModel: 'nomic-embed-text', chatModel: 'qwen2.5:7b', hasApiKey: false, apiKeyMasked: null };
  return {
    embedding: { ...provider },
    llm: { ...provider },
    chunking: { maxChars: 1200, codeMaxLines: 60, codeOverlapLines: 8 },
    rrf: { k: 60, lexical: 1, vector: 1 },
    search: { candidatePool: 50, chatTopK: 6 },
    chat: { strictDefault: true, queryRewrite: true, maxChunksPerDoc: 2 },
    editor: { autoSave: true, autoSaveDelayMs: 1500 },
    graph: { semanticThreshold: 0.55, maxNeighbors: 4 },
    queue: { concurrency: 2, maxAttempts: 4 },
    shortcut: 'CommandOrControl+Shift+Space',
    shortcutError: null,
    theme: 'system',
    closeToTray: true,
    secretStorage: { available: true, backend: 'Windows DPAPI' },
    ...over,
  };
};
