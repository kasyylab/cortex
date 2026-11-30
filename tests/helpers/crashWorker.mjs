import { parentPort } from 'node:worker_threads';

// Test worker: crashes on a request whose path ends with "crash.md", otherwise echoes "missing".
parentPort.on('message', (msg) => {
  if (msg.request.path.endsWith('crash.md')) process.exit(3);
  parentPort.postMessage({ id: msg.id, ok: true, result: { status: 'missing', path: msg.request.path } });
});
