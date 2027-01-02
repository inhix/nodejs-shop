/**
 * `pnpm --filter @shop/api telegram:setup [--test]` (docs/runbooks/telegram-alerts.md); in the API
 * image `node dist/notifications/telegram/telegram-setup.main.js`. Never imported by the app.
 */
import { telegramSettingsSchema } from '../../config/config.js';
import { telegramSetup } from './telegram-setup.js';

const env = telegramSettingsSchema.safeParse(process.env);
if (!env.success) {
  // Names only: a value may be the token.
  const names = [...new Set(env.error.issues.map(({ path }) => path.join('.')))];
  process.stderr.write(`Not written correctly: ${names.join(', ')}\n`);
  process.exit(2);
}
const { TELEGRAM_BOT_TOKEN: token } = env.data;
if (token === undefined) {
  process.stderr.write('TELEGRAM_BOT_TOKEN is not set. Get a token from @BotFather first.\n');
  process.exit(2);
}

process.exitCode = await telegramSetup(
  process.argv.slice(2),
  {
    out: (line) => process.stdout.write(`${line}\n`),
    error: (line) => process.stderr.write(`${line}\n`),
  },
  {
    baseUrl: env.data.TELEGRAM_API_URL,
    token,
    chatId: env.data.TELEGRAM_STAFF_CHAT_ID,
    adminUrl: env.data.ADMIN_URL,
  },
);
