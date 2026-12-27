import type { INestApplicationContext } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Logger } from 'nestjs-pino';

import { parseConfig } from '../config/config.js';
import type { AppConfig } from '../config/config.js';
import { WorkerLifecycle } from './worker-lifecycle.js';
import { WorkerHealthServer } from './health-server.js';
import { WorkerHeartbeat } from './heartbeat.js';
import { WorkerModule } from './worker.module.js';
import type { WorkerModuleOptions } from './worker.module.js';

export interface StartedWorker {
  readonly app: INestApplicationContext;
  /** The health server's port; differs from `PORT` only when a test asked for port 0. */
  readonly healthPort: number;
}

export interface CreateWorkerOptions extends WorkerModuleOptions {
  /** Tests pass 0 for a free port; otherwise `PORT` from the config. */
  readonly healthPort?: number;
}

/**
 * Builds the worker, opens its health endpoints, then starts its queue workers, schedules and
 * relay. Health comes first (#183 I6): with Redis down the worker still answers `/health/live`,
 * reports why it is not ready, and keeps trying, instead of hanging silently in a restart loop.
 */
export async function createWorker(
  config: AppConfig,
  options: CreateWorkerOptions = {},
): Promise<StartedWorker> {
  const app = await NestFactory.createApplicationContext(
    WorkerModule.forRoot(config, options),
    // abortOnError: off, or Nest ends the process itself and nobody reports why (#686 C5).
    // Nest types these options as a class, so a plain object literal trips this rule.
    // eslint-disable-next-line @typescript-eslint/no-unsafe-class-instance-assignment -- plain options object
    { bufferLogs: true, abortOnError: false },
  );
  app.useLogger(app.get(Logger));
  // On SIGTERM (ECS stopping the task), running jobs finish before the process exits.
  app.enableShutdownHooks();
  try {
    const healthPort = await app
      .get(WorkerHealthServer)
      .listen(config.HOST, options.healthPort ?? config.PORT);
    await app.get(WorkerLifecycle).start();
    app.get(WorkerHeartbeat).start();
    return { app, healthPort };
  } catch (error) {
    // E.g. the port is taken: close what started, so no job is cut off and no client leaks.
    await app.close();
    throw error;
  }
}

/** Validates config before anything else starts. Throws `ConfigValidationError` on bad config. */
export async function bootstrapWorker(
  env: Readonly<Record<string, string | undefined>>,
): Promise<StartedWorker> {
  return createWorker(parseConfig(env));
}
