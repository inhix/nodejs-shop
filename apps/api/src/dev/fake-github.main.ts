/**
 * `pnpm --filter @shop/api fake:github` (docs/runbooks/staff-helper.md, #549): a local stand-in
 * for GitHub's issues, for development only. Never imported by the app. Reads `FAKE_GITHUB_PORT`
 * (default 3012).
 */
import { createServer } from 'node:http';

import { createFakeGithub } from './fake-github.js';

const port = Number(process.env.FAKE_GITHUB_PORT ?? '3012');
const log = (line: string) => process.stdout.write(`${line}\n`);
const { handler } = createFakeGithub();

createServer((request, response) => {
  handler(request, response).catch((error: unknown) => {
    log(`Failed: ${error instanceof Error ? error.message : String(error)}`);
    if (!response.headersSent) response.writeHead(500);
    response.end();
  });
}).listen(port, '127.0.0.1', () => {
  log(`Fake GitHub on http://127.0.0.1:${String(port)} (development only).`);
  log('Point the API at it: docs/runbooks/staff-helper.md');
});
