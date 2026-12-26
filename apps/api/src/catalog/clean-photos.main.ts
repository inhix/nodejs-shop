/**
 * `pnpm --filter @shop/api clean-photos` (#601, ADR 0015): removes the hidden data, such as where
 * a photo was taken, from the photos already in storage. Never imported by the app.
 */
import { parseConfig } from '../config/config.js';
import { S3ObjectStorage } from '../platform/storage/s3-object-storage.js';
import { runCommand } from '../users/command-line.js';
import { cleanPhotos } from './clean-photos.js';

process.exitCode = await runCommand('clean-photos', async (_argv, io, db) => {
  const storage = new S3ObjectStorage(parseConfig(process.env));
  try {
    const { cleaned, alreadyClean, failed } = await cleanPhotos(db, storage);
    io.out(`Cleaned: ${String(cleaned)}. Already clean: ${String(alreadyClean)}.`);
    for (const key of failed) io.error(`Missing or damaged, look at it: ${key}`);
    return failed.length === 0 ? 0 : 1;
  } finally {
    storage.close();
  }
});
