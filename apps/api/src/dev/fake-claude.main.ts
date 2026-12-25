/**
 * `pnpm --filter @shop/api fake:claude` (docs/runbooks/staff-helper.md, #549): a local stand-in
 * for Claude, for development only. Never imported by the app. Reads `FAKE_CLAUDE_PORT`
 * (default 3011).
 */
import { createServer } from 'node:http';

import { withExtras } from './fake-claude-extras.js';
import { createFakeClaude } from './fake-claude.js';

const port = Number(process.env.FAKE_CLAUDE_PORT ?? '3011');
const log = (line: string) => process.stdout.write(`${line}\n`);
const handler = withExtras(createFakeClaude({ delayMs: 40 }));

createServer((request, response) => {
  handler(request, response).catch((error: unknown) => {
    log(`Failed: ${error instanceof Error ? error.message : String(error)}`);
    if (!response.headersSent) response.writeHead(500);
    response.end();
  });
}).listen(port, '127.0.0.1', () => {
  log(`Fake Claude on http://127.0.0.1:${String(port)} (development only).`);
  log('Point the API at it: docs/runbooks/staff-helper.md');
});
