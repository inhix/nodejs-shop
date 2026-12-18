# @shop/api

NestJS (Fastify adapter) API. Modular monolith; see the root `CLAUDE.md` for architecture rules.

## Run

```sh
pnpm --filter @shop/api dev     # compile with tsc, restart on change
pnpm --filter @shop/api test    # Vitest: unit (src/**/*.spec.ts), HTTP and integration (test/)
pnpm --filter @shop/api build && pnpm --filter @shop/api start
```

`pnpm dev` needs Postgres and Redis from `pnpm infra:up` (repo root) and the variables from `.env`.
Integration tests (`test/*.int.spec.ts`) start their own containers with Testcontainers, so they
need a running Docker daemon but not `infra:up`. Image tags are read from `docker-compose.yml`.
A run starts one Postgres and migrates a template database once (`test/support/global-setup.ts`);
each test file gets its own copy of it from `createTestDatabase()`. Tests that stop the server,
run migrations themselves or need Redis start dedicated containers. Unit tests need no Docker.

## Configuration

Validated with Zod at startup (`src/config/config.ts`). On invalid values the process prints the
variable names (never the values) and exits with code 1.

| Variable           | Default                       | Notes                                                  |
| ------------------ | ----------------------------- | ------------------------------------------------------ |
| `NODE_ENV`         | `development`                 | `development` enables pretty logs                      |
| `HOST`             | `127.0.0.1`                   | `0.0.0.0` in the Docker image                          |
| `PORT`             | `3000`                        |                                                        |
| `LOG_LEVEL`        | `info`                        | `fatal` `error` `warn` `info` `debug` `trace` `silent` |
| `DATABASE_URL`     | required                      | `postgres://` or `postgresql://`                       |
| `REDIS_URL`        | required                      | `redis://` or `rediss://` (TLS)                        |
| `API_DOCS_ENABLED` | on in `development`, else off | `true`/`1` or `false`/`0`; serves `/docs`              |

## API docs

With `API_DOCS_ENABLED` on (the default in development), `GET /docs` serves an interactive
[Scalar](https://scalar.com) API reference and `GET /docs/openapi.json` the OpenAPI document.
The document is the committed `@shop/contracts/openapi.json`, the same one the api-client is
generated from, so it changes only through `pnpm generate` after a contract change.

The page is self-contained: Scalar's script is served by the API, its web fonts are off and no
request proxy is set, so opening it contacts no outside servers. It stays off in production until
public docs are decided before launch.

## HTTP conventions

- Errors are RFC 9457 Problem Details (`application/problem+json`) with a `requestId`.
- Every response carries `x-request-id`. A well-formed incoming ID is reused, otherwise a UUID.
- `GET /health/live`: liveness, no dependencies. Used by the Docker `HEALTHCHECK`.
- `GET /health/ready`: readiness, for the load balancer. `200 ok` when Postgres and Redis respond,
  `200 degraded` when only Redis is down (checkout works without it), `503` Problem Details with a
  `checks` member when Postgres is down. Each check times out after 1 second.
- Neither health endpoint is logged.

## Database and migrations

Drizzle ORM on the shared `pg` pool (`DRIZZLE` and `PG_POOL` in `src/database/`). Column names
are snake_case, converted from camelCase keys (`src/database/casing.ts`).

To add a table:

1. Define it in `src/<module>/<module>.schema.ts` with the helpers in `src/database/columns.ts`
   (`id()`, `timestamps()`, `softDelete()`, `moneyAmount()`, `currency()`, `nonNegative()`).
2. Re-export it from `src/database/schema.ts`. Only that file and the owning module may import
   it; ESLint rejects imports from other modules (`eslint.module-boundaries.js`).
3. Run `pnpm db:generate` (repo root) and commit the new file in `migrations/`. Never edit a
   migration after it is merged. `test/database/migrations-in-sync.spec.ts` fails until the
   committed migrations match the schema.
4. Apply locally with `pnpm db:migrate`.

Migrations never run on startup. The deploy runs `node dist/database/migrate.js` from the API
image first. It applies all pending migrations in one transaction (a failure changes nothing),
holds a Postgres advisory lock so two runners cannot overlap, waits at most 10 seconds for a
table lock per statement, and exits 0 or 1. It needs only `DATABASE_URL` (and `LOG_LEVEL`).

## Dependencies

- Postgres: `pg` pool, connections open lazily on the first query.
- Redis: `redis` (node-redis) client. It connects in the background and reconnects forever with
  backoff, so a Redis outage never blocks boot. While disconnected, commands fail immediately.

## Docker

Built from the repo root: `docker build -f apps/api/Dockerfile -t shop-api .`
The image runs as the non-root `node` user and has a `HEALTHCHECK` on `/health/live`.
The same image applies migrations: `docker run --env DATABASE_URL=... shop-api node dist/database/migrate.js`.
