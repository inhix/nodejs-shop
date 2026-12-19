import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import type { FastifyInstance } from 'fastify';

/** Where the API reference is served, when `API_DOCS_ENABLED` is on. */
export const API_DOCS_PATH = '/docs';

/**
 * The committed OpenAPI document, the same one the generated api-client is built from. It ships
 * with @shop/contracts, so the Docker image has it; nothing is generated at runtime.
 */
export function readOpenApiDocument(): string {
  return readFileSync(new URL(import.meta.resolve('@shop/contracts/openapi.json')), 'utf8');
}

/** A `'sha256-…'` source for each inline `<script>` of a page, so CSP allows exactly those. */
export function inlineScriptHashes(html: string): string[] {
  const scripts = html.matchAll(/<script\b(?![^>]*\bsrc\s*=)[^>]*>([\s\S]*?)<\/script>/gi);
  return [...scripts].map((match) => {
    const digest = createHash('sha256')
      .update(match[1] ?? '')
      .digest('base64');
    return `'sha256-${digest}'`;
  });
}

/**
 * The docs page's Content-Security-Policy, in place of the API's deny-all one
 * (security-headers.ts). Everything comes from this API: Scalar's script, the document, and the
 * page's inline start-up script, allowed by its hash. Styles allow `'unsafe-inline'`: Scalar sets
 * inline styles at runtime, which no hash or nonce covers; with scripts locked down, an injected
 * style can only change how the page looks.
 */
export function docsPagePolicy(html: string): Record<string, string[]> {
  return {
    defaultSrc: ["'none'"],
    scriptSrc: ["'self'", ...inlineScriptHashes(html)],
    styleSrc: ["'self'", "'unsafe-inline'"],
    imgSrc: ["'self'", 'data:'],
    fontSrc: ["'self'", 'data:'],
    connectSrc: ["'self'"],
    baseUri: ["'none'"],
    formAction: ["'none'"],
    frameAncestors: ["'none'"],
  };
}

/**
 * Serves the Scalar API reference at `/docs` and the document at `/docs/openapi.json`.
 *
 * The page is self-contained: Scalar's script is served by this API (`/docs/js/scalar.js`),
 * its default web fonts are off, and no request proxy is set, so opening the docs contacts no
 * outside servers. Its Content-Security-Policy holds the browser to that.
 */
export async function registerApiDocs(app: NestFastifyApplication): Promise<void> {
  // Loaded only when the docs are on: the plugin bundles Scalar's ~4.7 MB script, which a
  // production process with docs off should not keep in memory.
  const { default: fastifyApiReference } = await import('@scalar/fastify-api-reference');
  // A plugin of its own (not shared with the app), so the hook applies to the docs' routes only.
  await app.register(async (docs: FastifyInstance) => {
    docs.addHook('onSend', async (_request, reply, payload) => {
      const html = String(reply.getHeader('content-type')).startsWith('text/html');
      if (html && typeof payload === 'string') {
        // Replaces the deny-all policy helmet set on this response, keeping its other headers.
        reply.helmet({
          contentSecurityPolicy: { useDefaults: false, directives: docsPagePolicy(payload) },
        });
      }
      return payload;
    });
    await docs.register(fastifyApiReference, {
      routePrefix: API_DOCS_PATH,
      logLevel: 'warn',
      configuration: {
        content: readOpenApiDocument(),
        withDefaultFonts: false,
      },
    });
  });
}
