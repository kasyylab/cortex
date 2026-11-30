import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { chunkDocument } from '../../domain/chunking';
import { meanVector } from '../../domain/search/vector';
import type { Embedder, IngestRequest, IngestResult, IngestedChunk } from '../../ports';
import type { ParserRegistry } from '../../adapters/parsers/registry';
import { docIdForPath, sha256Hex } from '../ids';

export interface PipelineDeps {
  parsers: ParserRegistry;
  embedderFor: (request: IngestRequest) => Embedder;
}

/** Text sent to the embedder: breadcrumb gives the model the document/section context. */
export function embeddingText(headingPath: string, text: string): string {
  return headingPath ? `${headingPath}\n\n${text}` : text;
}

/**
 * read → stat → SHA-256 → (unchanged ⇒ skip) → parse → chunk → embed → document vector.
 * Pure with respect to the database: the result is applied by the IndexWriter on the main thread.
 */
export async function runIngest(request: IngestRequest, deps: PipelineDeps): Promise<IngestResult> {
  let bytes: Uint8Array;
  let size: number;
  let mtimeMs: number;
  try {
    const st = await stat(request.path);
    if (!st.isFile()) return { status: 'missing', path: request.path };
    bytes = await readFile(request.path);
    size = st.size;
    mtimeMs = Math.floor(st.mtimeMs);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { status: 'missing', path: request.path };
    throw err;
  }
  const contentHash = sha256Hex(bytes);
  if (!request.force && request.knownHash === contentHash) return { status: 'unchanged', path: request.path, contentHash, size, mtimeMs };

  const fileName = path.basename(request.path);
  const ext = path.extname(fileName).toLowerCase();
  const parsed = await deps.parsers.parse({ path: request.path, fileName, ext, bytes });
  const docKey = docIdForPath(request.path);
  const drafts = chunkDocument(parsed, docKey, request.chunking);

  const embedder = deps.embedderFor(request);
  const vectors = drafts.length > 0 ? await embedder.embed(drafts.map((c) => embeddingText(c.headingPath, c.text))) : [];
  const chunks: IngestedChunk[] = drafts.map((c, i) => ({ ...c, embedding: vectors[i] ?? null }));
  const docEmbedding = meanVector(chunks.map((c) => c.embedding).filter((v): v is Float32Array => v !== null));
  return { status: 'indexed', path: request.path, contentHash, size, mtimeMs, parsed, chunks, docEmbedding, embeddingSignature: embedder.signature };
}
