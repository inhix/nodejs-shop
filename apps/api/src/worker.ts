import { runProcess } from './logging/fatal.js';
import { bootstrapWorker } from './worker/worker-bootstrap.js';

// The worker process (ADR 0018): same image as the API, started with `node dist/worker.js`.
await runProcess('worker', () => bootstrapWorker(process.env));
