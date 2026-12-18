import { createFatalLogger, exitOnFatal, handleFatalErrors } from './logging/fatal.js';
import { bootstrapWorker } from './worker/worker-bootstrap.js';

const fatalLogger = createFatalLogger();
handleFatalErrors(fatalLogger);

// The worker process (ADR 0018): same image as the API, started with `node dist/worker.js`.
try {
  await bootstrapWorker(process.env);
} catch (error) {
  // Invalid config included: its message lists variable names and reasons, never values.
  exitOnFatal(fatalLogger, 'bootstrap_failed', error);
}
