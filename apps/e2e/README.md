# @shop/e2e

End-to-end smoke tests and accessibility checks of the storefront (#342) and the admin (#542), with
Playwright in Chromium and axe.

```sh
pnpm e2e                                   # builds the API and storefront, then runs everything
pnpm e2e:admin                             # the admin's: builds the admin too
pnpm --filter @shop/e2e e2e                # runs without rebuilding (after a build)
pnpm --filter @shop/e2e e2e --project phone   # only the phone-sized run
E2E_KEEP_STACK=1 pnpm --filter @shop/e2e e2e  # leaves the stack running to look at a failure
```

Both use the same ports: run one at a time.

Needs Docker running, and Chromium once: `pnpm --filter @shop/e2e exec playwright install chromium`.

The load tests live here too (`load/`, `pnpm load`) and share the code that starts the containers and
services: see `docs/load-tests.md`.

## What runs

The global setup (`stack/global-setup.ts`) starts its own stack and never touches the
developer's: Postgres, Redis and Mailpit containers (the images `docker-compose.yml` pins) on their own
ports, migrations, a throwaway staff account, the built API, worker and fake payment providers
(`apps/api/src/dev`, monobank and LiqPay each at an address of its own, as in reality), and a fresh copy of the storefront's standalone build (the server writes
rendered pages into its build folder, which would carry one run's data into the next). It seeds
two categories, two products, a page of fabrics (the first with stock and samples) and a made-up Nova Poshta city with a branch and a locker. Services log
to `.stack/*.log`. The teardown stops them, waits for them to exit, then removes the containers.

| Ports                                                                        |                                            |
| ---------------------------------------------------------------------------- | ------------------------------------------ |
| 4100 API, 4103 worker, 4119 fake monobank, 4120 fake LiqPay, 4101 storefront | 54532 Postgres, 54579 Redis, 54525 Mailpit |

`pnpm e2e:admin` adds the admin, SeaweedFS for photos and the fake Nova Poshta
(`docs/runbooks/nova-poshta-sandbox.md`), on ports 4102, 54533 and 4110.

## Tests

- `orders.spec.ts`: a guest's cash-on-delivery order from the home page (also on a phone-sized
  screen, `@phone`), and a card order through the fake monobank page whose order page turns
  "Оплачено" once the provider's webhook arrives; the same through LiqPay's form; a guest's order
  opened in another browser from the link in the confirmation email; a declined card, then paid again
  or switched to cash on delivery; an order cancelled, with its last piece on sale again; a discount
  code.
- `account.spec.ts`: saved personal details that checkout fills in (also `@phone`); register, sign out, sign in, order while signed in, find it in "Мої
  замовлення"; a confirmation link opened signed out (#476); a guest's cart joined with the account's
  at sign-in; a forgotten password changed through the emailed link.
- `samples.spec.ts`: a fabric sample ordered alone (card only) and beside a length of the same
  fabric (cash on delivery works), and no sample button where there are none.
- `accessibility.spec.ts` and the account test: axe (WCAG 2.1 A and AA) on the home page,
  catalog, category, product, cart, checkout, an order, sign-in, registration, the account
  pages and a legal page. Serious and critical violations fail; others are attached to the report.
  Next.js takes the page's title away for 0.3 s when a server action refreshes the page, so the check
  runs again while the title is missing (#582).

The worker's work is checked by its emails (`emailText()` reads them from Mailpit): one arrives only
if the outbox, the queue and the job all ran (#433 R4). Popular searches and fabrics are still
written by SQL, because their jobs run once an hour or need five visitors.

The admin's, in `tests/admin/`:

- `orders.spec.ts`: a cash-on-delivery order placed in the storefront is packed, gets a waybill with its label printed, and
  is shipped once the parcel is handed over.
- `products.spec.ts`: a new fabric with two colours, stock and an uploaded photo appears in the shop.
- `sign-in.spec.ts`: the second factor's set-up and the next sign-in with it; a customer is refused;
  staff who are not administrators see no users and no reports.
- `accessibility.spec.ts`: axe on every page, and on the main ones at phone width. Add new pages here.

The storefront and the admin share `localhost`, and so its cookies: a test that uses both gives each
its own browser context.

Each test starts with Redis's per-IP limits (`ratelimit:*`) cleared: every test comes from
127.0.0.1. Nothing else is, because the worker's queues are in the same Redis. Clicks wait
for React to hydrate the element (`hydrated()`): a click on server-rendered HTML does nothing.

In CI the `e2e` and `e2e-admin` jobs run side by side on every PR and push to `main`. Each uploads
its report, traces and service logs when it fails.

## Why lint and typecheck do not build the apps

This package depends on the API, the storefront and the admin only to run them, so `turbo.json` gives
`@shop/e2e#lint` and `@shop/e2e#typecheck` their own `dependsOn` without the apps. With the usual
`^build`, turbo ran `next build` while the storefront's own lint or typecheck generated route
types. The build empties `.next`, and the run failed now and then with
`ENOENT … .next/types/routes.d.ts` (#401). `pnpm e2e` and
`pnpm e2e:admin` still build the apps they need first.
