/**
 * `pnpm --filter @shop/api setup-app-user` (docs/runbooks/database-user.md); in the image
 * `node dist/database/setup-app-user.js`. Never imported by the app.
 */
import { runCommand } from '../users/command-line.js';
import { setupAppUserCommand } from './setup-app-user-command.js';

process.exitCode = await runCommand('setup-app-user', (argv, io, db) =>
  setupAppUserCommand(argv, io, db, process.env.APP_DATABASE_URL),
);
