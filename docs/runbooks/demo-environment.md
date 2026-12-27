# The demo environment (Railway)

A demo of the storefront and the admin with made-up data (ADR 0029). It is **not production**:
no card payments, no real Nova Poshta, Checkbox or email. Never put real customer data in it.

Railway project: `nodejs-shop-demo` (environment `production` is Railway's default name; it is
still the demo). Services: `api`, `worker`, `storefront`, `admin`, `postgres`, `redis`,
`seaweedfs`, `mailpit`.

## Deploy a commit

Railway builds from an upload, not from GitHub. From the repository root, with the Railway CLI
signed in to the account that owns the project:

```sh
dir=$(mktemp -d)
git archive origin/main | tar -x -C "$dir"
# Railway's builder wants its own ID on cache mounts; drop the pnpm cache mount for the upload.
sed -i.bak 's|RUN --mount=type=cache,id=pnpm-store,target=/pnpm-store |RUN |' "$dir"/apps/*/Dockerfile
cd "$dir"
railway link --project nodejs-shop-demo --environment production
railway down --service worker --yes        # 1. removes its deployment, not the service
railway up --service api &&               # 2. applies the migrations, then starts the new API
  railway up --service worker &&          # 3.
  railway up --service storefront &&      # 4.
  railway up --service admin
```

Without `--detach`, `railway up` waits until the deployment runs and fails if it does not, so `&&`
stops at the first problem.

### Why this order

It holds for every environment, production in Phase 8 included (#433 R5):

1. **Stop the worker.** An old worker marks events of a type it does not know as published, so the
   job the new version has for them never runs: a lost email or receipt. Stopped, nothing is lost:
   events and jobs wait in Postgres and Redis. Emails and receipts are late by the length of the
   release.
2. **The API, with the migrations** as its pre-deploy command, before the new version starts.
3. **The worker**, which needs the new tables.
4. **The storefront and the admin**, which need the new API.

Between the migrations and the new API, the old API runs on the new tables for a moment. That can
fail: after migration 0059 the old version could not add to the cart, because the unique constraint
it named was gone. From the first real customers on, a release that removes or renames something the
running version uses is split in two: the first adds the new thing and uses it, the next removes the
old one.

**Only forward.** Once fabric or samples are sold, never go back to a version from before migrations
0055–0060: it would read 13 steps of 10 cm as 13 pieces, and a sample as a whole product. Fix the
problem in a new release instead.

### If the migrations stop

The pending migrations roll back together (unless one is marked `no-transaction`: the error then
says what was kept), the old API goes on, and the worker is still stopped: fix
the cause and repeat, or start the old worker again (deploy the old commit's `worker`). Known case:

- **0048** fails with `could not create unique index "payments_one_counted_per_order"` when an order
  has two succeeded payments that both count (#433 R10). It is right to stop: one of them must go
  back to the customer. Find them:

  ```sql
  SELECT order_id, array_agg(id) FROM payments
  WHERE status = 'succeeded' AND excess_reason IS NULL GROUP BY order_id HAVING count(*) > 1;
  ```

  Do not delete a payment. A developer checks both at the provider, marks the extra one
  `excess_reason = 'duplicate'` with a reviewed script and has it refunded, then the release is
  repeated. No database has this problem today: the shop has not sold anything yet, and a database
  with 0048 never allows it.

## Variables

Set in Railway, never in the repository. References like `${{postgres.RAILWAY_PRIVATE_DOMAIN}}`
point at the other services.

| Service | Variables |
| --- | --- |
| `api`, `worker` | `NODE_ENV=test`, `HOST=::`, `DATABASE_URL`, `REDIS_URL`, `TRUST_PROXY` (Railway's private ranges), `S3_*` and `ASSETS_BASE_URL` (SeaweedFS), `EMAIL_SENDER=mailpit`, `MAILPIT_URL`, `EMAIL_FROM`, `EMAIL_FROM_NAME`, `SUPPORT_EMAIL` (the reply address; optional with Mailpit), `STAFF_ALERT_EMAIL`, `STOREFRONT_URL`, `ORDER_TOKEN_KEY` and `SECOND_FACTOR_KEY` (random values, the same in both services), `STOREFRONT_REFRESH_SECRET` (random, 32+ characters, the same in the storefront; optional), `RAILWAY_DOCKERFILE_PATH=apps/api/Dockerfile`; `PORT=3000` on the API, `WORKER_PORT=3003` on the worker |
| `storefront`, `admin` | `API_URL=http://${{api.RAILWAY_PRIVATE_DOMAIN}}:3000`, `ASSETS_BASE_URL`, `HOSTNAME=0.0.0.0`, `PORT=3000`, `RAILWAY_DOCKERFILE_PATH=apps/<app>/Dockerfile`; on the storefront also `STOREFRONT_URL` (its public address, as on the API). Never `STOREFRONT_INDEXABLE`: the demo stays out of search results. Optionally made-up `SELLER_*` details (never real ones); without them the legal pages show "[буде додано]" |
| `postgres` | `POSTGRES_USER`, `POSTGRES_DB`, `POSTGRES_PASSWORD` |
| `seaweedfs` | `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` (its admin identity); the start command writes an `s3.json` like `docker/seaweedfs/s3.json` with that identity added |
| `mailpit` | `MP_UI_AUTH` (`user:password` for its page), `MP_SEND_API_AUTH_ACCEPT_ANY=true` (the API sends over the private network) |

A new variable in `.env.example` that the API needs at boot has to be added here and in
Railway before the next deploy.

## Demo data

The API and Postgres have no public address. For seeding, open a TCP proxy to the one you need
(`railway tcp-proxy create --service postgres --port 5432`, or `--service api --port 3000`),
and delete it as soon as the job is done (`railway tcp-proxy delete`).

- **Pickup points:** no Nova Poshta key, so the directory sync is off. `demo-pickup-points.sql`
  inserts three cities and six made-up points (refs start with `demo-`); run it against the
  proxied database.
- **Demo admin:** `create-admin` from a local build of the API with `DATABASE_URL` pointing at
  the proxied database (`docs/runbooks/first-admin.md`), password through `--password-stdin`.
  Email `admin@shop-demo.example`; keep the password in a password manager, never in the repo.
  Then sign in to the admin app once to set up the second factor, and keep its key and recovery
  codes in the password manager too.
- **Catalog:** categories, products, variants and stock through the admin API (sign in with
  `POST /auth/login`, pass the second factor with `POST /me/second-factor/verify` and a code from
  the authenticator app, use the token it returns, then `POST /admin/categories`, `POST /admin/products`,
  `PUT /admin/variants/{id}/stock`), or the admin app once 6c is merged. No product images yet: the API presigns
  uploads for `S3_ENDPOINT`, SeaweedFS's private address, which no browser can reach. Images
  need a public upload address for SeaweedFS (open with 6c); the admin then needs it as
  `IMAGE_UPLOAD_URL`.

## Reset

Delete the `postgres` volume's data (or the service and its volume), redeploy `postgres`, then
the API (migrations run again), and seed again. SeaweedFS and Redis keep their own volumes.

## Tear down

Delete the Railway project. Nothing else depends on it.
