import { ConfigValidationError } from './config/config.js';
import { bootstrapWorker } from './worker/worker-bootstrap.js';

// The worker process (ADR 0018): same image as the API, started with `node dist/worker.js`.
try {
  await bootstrapWorker(process.env);
} catch (error) {
  if (error instanceof ConfigValidationError) {
    // The logger is not configured yet; write the reason and refuse to start.
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  }
  throw error;
}
