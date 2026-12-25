/**
 * `pnpm --filter @shop/api reseal-second-factors`
 * (docs/runbooks/staff-second-factor.md). Never imported by the app.
 */
import { parseSecondFactorKeys } from '../config/config.js';
import { TokenSealer } from '../platform/sealed-token.js';
import { runCommand } from './command-line.js';
import { resealSecondFactors } from './reseal-second-factors-command.js';

process.exitCode = await runCommand('reseal-second-factors', (argv, io, db) => {
  const keys = parseSecondFactorKeys(process.env);
  const sealer = TokenSealer.fromBase64(keys.SECOND_FACTOR_KEY, keys.SECOND_FACTOR_KEY_PREVIOUS);
  return resealSecondFactors(argv, io, db, sealer);
});
