import { HttpStatus } from '@nestjs/common';

import { ProblemException } from '../http/problem-details.filter.js';
import { ValidationProblemException } from '../http/validation.js';

/**
 * Helpers shared by the catalog's staff editing endpoints (docs/api-conventions.md, "Editing:
 * optimistic concurrency").
 */

export function conflict(
  code: string,
  detail: string,
  extensions?: Record<string, unknown>,
): ProblemException {
  return new ProblemException(HttpStatus.CONFLICT, { code, detail, extensions });
}

export function notFound(what: string): ProblemException {
  return new ProblemException(HttpStatus.NOT_FOUND, { detail: `No such ${what}.` });
}

/** 409 `stale_version`, with the current version so the admin app can reload. */
export function staleVersion(what: string, currentVersion: number): ProblemException {
  return conflict(
    'stale_version',
    `Someone changed this ${what} since you loaded it. Reload and try again.`,
    { currentVersion },
  );
}

/** 400 at `pointer`: the body refers to a category that does not exist (or was deleted). */
export function unknownCategory(pointer: string): ValidationProblemException {
  return new ValidationProblemException([
    { in: 'body', pointer, code: 'unknown_category', detail: 'No such category.' },
  ]);
}

/** 400 at `/slug`: no slug was given and none can be made from the name. */
export function slugRequired(): ValidationProblemException {
  return new ValidationProblemException([
    {
      in: 'body',
      pointer: '/slug',
      code: 'slug_required',
      detail: 'The name has no letters or digits to build a slug from; give a slug.',
    },
  ]);
}

/** Equal values, ignoring object key order (jsonb stores `{ uk, en }` in its own order). */
export function sameValue(a: unknown, b: unknown): boolean {
  return canonicalJson(a) === canonicalJson(b);
}

/** JSON with object keys sorted, so equal values give equal strings (e.g. attribute sets). */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonical(value));
}

function canonical(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(canonical);
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, entry]) => entry !== undefined)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, entry]) => [key, canonical(entry)]),
  );
}

/**
 * The fields of a `PATCH` that are sent and differ from the row, as audit changes. An empty
 * result means the edit changes nothing.
 */
export function changedFields(
  current: Readonly<Record<string, unknown>>,
  requested: Readonly<Record<string, unknown>>,
): Record<string, { from: unknown; to: unknown }> {
  const changes: Record<string, { from: unknown; to: unknown }> = {};
  for (const [field, value] of Object.entries(requested)) {
    if (field === 'version' || value === undefined) continue;
    if (!sameValue(current[field], value)) changes[field] = { from: current[field], to: value };
  }
  return changes;
}
