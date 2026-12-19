import { bootstrap } from './bootstrap.js';
import { createFatalLogger, exitOnFatal, handleFatalErrors } from './logging/fatal.js';

const fatalLogger = createFatalLogger();
handleFatalErrors(fatalLogger);

try {
  await bootstrap(process.env);
} catch (error) {
  // Invalid config included: its message lists variable names and reasons, never values.
  exitOnFatal(fatalLogger, 'bootstrap_failed', error);
}
