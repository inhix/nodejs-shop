/**
 * `pnpm --filter @shop/api reset-second-factor --email <email>`
 * (docs/runbooks/staff-second-factor.md). Never imported by the app.
 */
import { runCommand } from './command-line.js';
import { resetSecondFactor } from './second-factor-command.js';

process.exitCode = await runCommand('reset-second-factor', resetSecondFactor);
