import { readFileSync } from 'node:fs';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';

/** Where the API reference is served, when `API_DOCS_ENABLED` is on. */
export const API_DOCS_PATH = '/docs';

/**
 * The committed OpenAPI document, the same one the generated api-client is built from. It ships
 * with @shop/contracts, so the Docker image has it; nothing is generated at runtime.
 */
export function readOpenApiDocument(): string {
  return readFileSync(new URL(import.meta.resolve('@shop/contracts/openapi.json')), 'utf8');
}

/**
 * Serves the Scalar API reference at `/docs` and the document at `/docs/openapi.json`.
 *
 * The page is self-contained: Scalar's script is served by this API (`/docs/js/scalar.js`),
 * its default web fonts are off, and no request proxy is set, so opening the docs contacts no
 * outside servers.
 */
export async function registerApiDocs(app: NestFastifyApplication): Promise<void> {
  // Loaded only when the docs are on: the plugin bundles Scalar's ~4.7 MB script, which a
  // production process with docs off should not keep in memory.
  const { default: fastifyApiReference } = await import('@scalar/fastify-api-reference');
  await app.register(fastifyApiReference, {
    routePrefix: API_DOCS_PATH,
    logLevel: 'warn',
    configuration: {
      content: readOpenApiDocument(),
      withDefaultFonts: false,
    },
  });
}
