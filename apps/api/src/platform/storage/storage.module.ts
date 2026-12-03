import { Inject, Module } from '@nestjs/common';
import type { DynamicModule, OnApplicationShutdown } from '@nestjs/common';

import { OBJECT_STORAGE } from './object-storage.js';
import { S3ObjectStorage } from './s3-object-storage.js';
import type { StorageConfig } from './s3-object-storage.js';

/** Provides `OBJECT_STORAGE` app-wide (ADR 0015). Nothing connects until the first call. */
@Module({})
export class StorageModule implements OnApplicationShutdown {
  constructor(@Inject(OBJECT_STORAGE) private readonly storage: S3ObjectStorage) {}

  static forRoot(config: StorageConfig): DynamicModule {
    return {
      module: StorageModule,
      global: true,
      providers: [{ provide: OBJECT_STORAGE, useFactory: () => new S3ObjectStorage(config) }],
      exports: [OBJECT_STORAGE],
    };
  }

  onApplicationShutdown(): void {
    this.storage.close();
  }
}
