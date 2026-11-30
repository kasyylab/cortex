import { parentPort } from 'node:worker_threads';

// Test worker: holds each task for 80 ms, then reports the path as missing.
parentPort.on('message', (msg) => {
  setTimeout(() => parentPort.postMessage({ id: msg.id, ok: true, result: { status: 'missing', path: msg.request.path } }), 80);
});
