/**
 * `pnpm --filter @shop/api requeue-events` (docs/runbooks/money-problems.md); in the API image
 * `node dist/platform/outbox/requeue-events.main.js`. Never imported by the app.
 */
import { runCommand } from '../../users/command-line.js';
import { requeueEvents } from './requeue-events.js';

process.exitCode = await runCommand('requeue-events', (argv, io, db) =>
  requeueEvents(argv, io, db),
);
