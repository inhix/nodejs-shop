# A test shop with hundreds of products

`pnpm seed:shop` fills an **empty** shop with made-up products (#781): 21 categories in two levels and
300 products in about a minute, or as many as `--products` says (up to 5000). It enters them through the admin's own
services, so they follow the same rules as products typed by staff.

The shop is the same every time, except that its sales are planned around today:

- fabrics by the metre and goods by the piece, with descriptions, SEO titles and descriptions, details,
  colours, sizes, samples and stock;
- every tenth product only in Ukrainian, and every tenth without Russian;
- every eighth sold out, some with one variant sold out; every ninth with a sale (on now, planned, or on its last day);
- a few drafts and archived products, and one very long name.

It refuses a shop that has any product or category, and `NODE_ENV=production`. It adds no orders,
customers or photos.

## Beside the usual shop

A test shop needs its own database, storage bucket and Redis database. **Never let it use the usual
shop's bucket:** the nightly image sweep deletes every photo its database does not know.

1. Make the database (names as in `.env`):

   ```sh
   docker compose exec postgres sh -c 'createdb -U "$POSTGRES_USER" shop_test'
   ```

2. In the terminal that will run the test shop, set these; they win over `.env`. Put your own
   password into the first:

   ```sh
   export DATABASE_URL=postgres://shop:change-me-local-only@127.0.0.1:5432/shop_test
   export REDIS_URL=redis://127.0.0.1:6379/1
   export S3_BUCKET=shop-test-media
   export ASSETS_BASE_URL=http://127.0.0.1:8333/shop-test-media
   ```

3. In the same terminal:

   ```sh
   pnpm db:migrate
   pnpm seed:shop
   pnpm dev
   ```

   One checkout runs one `pnpm dev` at a time: stop the usual shop first, or use another checkout.
   For the admin, make an account as in [first-admin.md](first-admin.md), in this terminal too.

To start again, or after a run that was stopped halfway, drop the database and repeat:

```sh
docker compose exec postgres sh -c 'dropdb -U "$POSTGRES_USER" shop_test'
```
