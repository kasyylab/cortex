import { createEmbedder } from '../../adapters/providers/factory';
import { defaultParsers, type ParserRegistry } from '../../adapters/parsers/registry';
import type { Embedder, IngestProcessor, IngestRequest, IngestResult } from '../../ports';
import { runIngest } from './pipeline';

/** Runs the pipeline on the calling thread (tests, CLI). */
export class InlineIngestProcessor implements IngestProcessor {
  constructor(
    private readonly parsers: ParserRegistry = defaultParsers,
    private readonly embedderFor: (request: IngestRequest) => Embedder = (r) => createEmbedder(r.embedding),
  ) {}

  process(request: IngestRequest): Promise<IngestResult> {
    return runIngest(request, { parsers: this.parsers, embedderFor: this.embedderFor });
  }

  close(): Promise<void> {
    return Promise.resolve();
  }
}
