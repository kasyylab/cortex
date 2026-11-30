import { parentPort } from 'node:worker_threads';
import { createEmbedder } from '../../adapters/providers/factory';
import { defaultParsers } from '../../adapters/parsers/registry';
import type { WorkerRequestMessage, WorkerResponseMessage } from '../../adapters/workers/workerPool';
import { runIngest } from '../../application/ingest/pipeline';
import { isCortexError } from '../../domain/errors';

/** Worker thread entry: parse → chunk → embed off the main thread. */
const port = parentPort;
if (!port) throw new Error('ingestWorker must run inside a worker thread');

port.on('message', (msg: WorkerRequestMessage) => {
  runIngest(msg.request, { parsers: defaultParsers, embedderFor: (r) => createEmbedder(r.embedding) })
    .then((result) => {
      const transfer: ArrayBuffer[] = [];
      if (result.status === 'indexed') {
        for (const c of result.chunks) if (c.embedding && c.embedding.buffer instanceof ArrayBuffer) transfer.push(c.embedding.buffer);
      }
      const response: WorkerResponseMessage = { id: msg.id, ok: true, result };
      port.postMessage(response, [...new Set(transfer)]);
    })
    .catch((err: unknown) => {
      const response: WorkerResponseMessage = {
        id: msg.id,
        ok: false,
        error: { code: isCortexError(err) ? err.code : null, message: err instanceof Error ? err.message : String(err) },
      };
      port.postMessage(response);
    });
});
