import { Inject, Module } from '@nestjs/common';
import type { DynamicModule, OnApplicationShutdown } from '@nestjs/common';

import type { AppConfig } from '../../config/config.js';
import { OBJECT_STORAGE, PRIVATE_STORAGE } from './object-storage.js';
import { PrivatePhotos } from './private-photos.js';
import { S3FileStorage, S3ObjectStorage } from './s3-object-storage.js';
import type { StorageConfig } from './s3-object-storage.js';

type Config = StorageConfig & Pick<AppConfig, 'S3_PRIVATE_BUCKET'>;

/**
 * Provides `OBJECT_STORAGE` and `PrivatePhotos` app-wide (ADR 0015, ADR 0060). Nothing connects until
 * the first call.
 */
@Module({})
export class StorageModule implements OnApplicationShutdown {
  constructor(
    @Inject(OBJECT_STORAGE) private readonly storage: S3ObjectStorage,
    @Inject(PRIVATE_STORAGE) private readonly privateStorage: S3FileStorage | undefined,
  ) {}

  static forRoot(config: Config): DynamicModule {
    return {
      module: StorageModule,
      global: true,
      providers: [
        { provide: OBJECT_STORAGE, useFactory: () => new S3ObjectStorage(config) },
        {
          provide: PRIVATE_STORAGE,
          useFactory: () =>
            config.S3_PRIVATE_BUCKET === undefined
              ? undefined
              : new S3FileStorage(config, config.S3_PRIVATE_BUCKET),
        },
        PrivatePhotos,
      ],
      exports: [OBJECT_STORAGE, PrivatePhotos],
    };
  }

  onApplicationShutdown(): void {
    this.storage.close();
    this.privateStorage?.close();
  }
}
