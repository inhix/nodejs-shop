# A test shop with hundreds of products

`pnpm seed:shop` fills an **empty** shop with made-up products (#781): 21 categories in two levels and
300 products in about a minute, or as many as `--products` says (up to 5000). It enters them through the
admin's own services, so they follow the same rules as products typed by staff.

The shop is the same every time, except that its sales and orders are dated around today:

- fabrics by the metre and goods by the piece, with descriptions, SEO titles and descriptions, details,
  colours, sizes, samples and stock;
- every tenth product only in Ukrainian, and every tenth without Russian;
- every eighth sold out, some with one variant sold out; every ninth with a sale (on now, planned, or on
  its last day);
- drawn photos: a fabric's pattern in each of its colours, simple drawings of other goods and a picture
  for every category; every twelfth product has no photo;
- a few drafts and archived products, and one very long name;
- the settings: the line above the header, contact links, phone, email and opening hours;
- eight customers and a staff member, all with one password that the command shows once, at its end;
- six discount codes: for any order, from a minimum, used up, not started, over and switched off;
- 40 orders of the last two months, by customers and guests, in every status cash on delivery has, with
  discounts, samples and notes.

There are no card orders: no bank would know their payments, so the shop could neither check nor refund
them. The parcels' numbers are zeros at the front, which no real parcel has. With a real Nova Poshta key the
shop asks about those on their way and is told they do not exist: leave `NOVA_POSHTA_API_KEY` empty.
Nobody is sent an email about these orders. Where Nova Poshta's directory is empty, the command adds four made-up branches.

It refuses a shop that has any product or category, and `NODE_ENV=production`. It also refuses a bucket
that has photos in it already. `--no-photos` leaves them out and needs no storage. `--no-orders` leaves out users, discount codes and orders.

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

3. Once, if the storage was started before `shop-test-media` was in `docker/seaweedfs/s3.json`, restart
   it, or the pages may not show the photos: `docker compose restart seaweedfs`.
4. In the same terminal as in step 2:

   ```sh
   pnpm db:migrate
   pnpm seed:shop
   pnpm dev
   ```

   One checkout runs one `pnpm dev` at a time: stop the usual shop first, or use another checkout.
   The worker makes smaller copies of the photos, 50 a minute; until then the pages show the originals.
   For the admin, make an account as in [first-admin.md](first-admin.md), in this terminal too.

To start again, or after a run that was stopped halfway, remove the test shop's database and bucket, then
repeat:

```sh
docker compose exec postgres sh -c 'dropdb -U "$POSTGRES_USER" shop_test'
echo 's3.bucket.delete -name shop-test-media' | docker compose exec -T seaweedfs weed shell
```
