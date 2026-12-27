import { Global, Inject, Module } from '@nestjs/common';
import type { DynamicModule, OnApplicationShutdown } from '@nestjs/common';
import type { ErrorReporter } from '@shop/error-reports';

const ERROR_REPORTER = Symbol('ERROR_REPORTER');

/** How long the last reports may hold up a normal stop. */
const FLUSH_MS = 2_000;

/**
 * Sends what was logged while the program stopped (#686 C8). Nest runs the shutdown hooks of global
 * modules last, and those in reverse order: this one goes first in the root module's imports, so
 * that no other hook comes after it.
 */
@Global()
@Module({})
export class ErrorReportsModule implements OnApplicationShutdown {
  constructor(@Inject(ERROR_REPORTER) private readonly reporter: ErrorReporter) {}

  static forRoot(reporter: ErrorReporter): DynamicModule {
    return {
      module: ErrorReportsModule,
      providers: [{ provide: ERROR_REPORTER, useValue: reporter }],
    };
  }

  async onApplicationShutdown(): Promise<void> {
    await this.reporter.flush(FLUSH_MS);
  }
}
