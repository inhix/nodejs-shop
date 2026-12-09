import type { INestApplicationContext } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Logger } from 'nestjs-pino';

import { parseConfig } from '../config/config.js';
import type { AppConfig } from '../config/config.js';
import { WorkerLifecycle } from './worker-lifecycle.js';
import { WorkerHealthServer } from './health-server.js';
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

/** Builds the worker, starts its queue workers and schedules, then its health endpoints. */
export async function createWorker(
  config: AppConfig,
  options: CreateWorkerOptions = {},
): Promise<StartedWorker> {
  const app = await NestFactory.createApplicationContext(
    WorkerModule.forRoot(config, options),
    // Nest types these options as a class, so a plain object literal trips this rule.
    // eslint-disable-next-line @typescript-eslint/no-unsafe-class-instance-assignment -- plain options object
    { bufferLogs: true },
  );
  app.useLogger(app.get(Logger));
  // On SIGTERM (ECS stopping the task), running jobs finish before the process exits.
  app.enableShutdownHooks();
  await app.get(WorkerLifecycle).start();
  const healthPort = await app
    .get(WorkerHealthServer)
    .listen(config.HOST, options.healthPort ?? config.PORT);
  return { app, healthPort };
}

/** Validates config before anything else starts. Throws `ConfigValidationError` on bad config. */
export async function bootstrapWorker(
  env: Readonly<Record<string, string | undefined>>,
): Promise<StartedWorker> {
  return createWorker(parseConfig(env));
}
