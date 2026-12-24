/**
 * `pnpm --filter @shop/api fake:nova-poshta` (docs/runbooks/nova-poshta-sandbox.md, #435): a
 * local stand-in for Nova Poshta, for development only. Never imported by the app.
 *
 * Reads `FAKE_NOVA_POSHTA_PORT` (default 3010) and `REDIS_URL` from the root `.env`: after a
 * parcel moves it queues the tracking job, so the shop learns at once instead of within 2 hours.
 */
import { createServer } from 'node:http';

import { Queue } from 'bullmq';

import { createQueueRedisClient, queueConnection } from '../platform/queue/queue-redis.js';
import { QUEUE_PREFIX } from '../platform/queue/queues.js';
import { createFakeNovaPoshta } from './fake-nova-poshta.js';

const port = Number(process.env.FAKE_NOVA_POSHTA_PORT ?? '3010');
const redisUrl = process.env.REDIS_URL;
const log = (line: string) => process.stdout.write(`${line}\n`);

const queue =
  redisUrl === undefined
    ? undefined
    : new Queue('shipping', {
        connection: queueConnection(createQueueRedisClient(redisUrl)),
        prefix: QUEUE_PREFIX,
      });

const handler = createFakeNovaPoshta({
  log,
  onMoved: async () => {
    if (queue === undefined) {
      log('REDIS_URL is not set: the shop learns at its next tracking run (every 2 hours)');
      return;
    }
    const jobId = `shipping.track_parcels.manual-${String(Date.now())}`;
    await queue.add('shipping.track_parcels', {}, { jobId });
  },
});

createServer((request, response) => {
  handler(request, response).catch((error: unknown) => {
    log(`Failed: ${error instanceof Error ? error.message : String(error)}`);
    if (!response.headersSent) response.writeHead(500);
    response.end();
  });
}).listen(port, '127.0.0.1', () => {
  log(`Fake Nova Poshta on http://127.0.0.1:${String(port)} (development only).`);
  log('Point the API and the worker at it: docs/runbooks/nova-poshta-sandbox.md');
});
