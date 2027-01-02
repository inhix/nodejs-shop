/**
 * `pnpm --filter @shop/api fake:telegram` (docs/runbooks/telegram-alerts.md, #820): a local stand-in
 * for Telegram's Bot API, for development only. Never imported by the app. Reads
 * `FAKE_TELEGRAM_PORT` (default 3014).
 */
import { createServer } from 'node:http';

import { createFakeTelegram } from './fake-telegram.js';

const port = Number(process.env.FAKE_TELEGRAM_PORT ?? '3014');
const log = (line: string) => process.stdout.write(`${line}\n`);
const { handler } = createFakeTelegram();

createServer((request, response) => {
  handler(request, response).catch((error: unknown) => {
    log(`Failed: ${error instanceof Error ? error.message : String(error)}`);
    if (!response.headersSent) response.writeHead(500);
    response.end();
  });
}).listen(port, '127.0.0.1', () => {
  log(`Fake Telegram on http://127.0.0.1:${String(port)} (development only).`);
  log('Point the worker at it: docs/runbooks/telegram-alerts.md');
});
