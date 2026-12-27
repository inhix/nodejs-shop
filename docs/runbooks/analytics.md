# Visits and the steps to an order (Umami)

Why and what is counted: [ADR 0047](../adr/0047-analytics.md). Off unless the storefront has
`ANALYTICS_URL` and `ANALYTICS_SITE_ID`.

## On your computer

1. `pnpm infra:analytics` starts Umami on <http://127.0.0.1:3013>, with a Postgres of its
   own. The first start takes about a minute.
2. `pnpm analytics:setup` makes the shop's site in Umami and the report «Кроки до замовлення», and prints the
   site's ID. It can be repeated: what is there stays.
3. Put the settings into `.env` and restart `pnpm dev`:

   ```sh
   ANALYTICS_URL=http://127.0.0.1:3013
   ANALYTICS_PUBLIC_URL=http://127.0.0.1:3013
   ANALYTICS_SITE_ID=<the ID>
   ```

   The storefront counts with the first and the last. The admin's links in «Звіти» need the last two.
4. Sign in to Umami as `admin` with the password `umami`, and change it under the profile. The language is
   there too. From then on step 2 needs `UMAMI_PASSWORD`.
5. Open some pages of the shop. They appear in Umami within seconds; the steps are under
   Events and in the report, opened from «Звіти» → «Кроки до замовлення».

`pnpm infra:down` stops it, `pnpm infra:reset` deletes its data with everything else.

## Nothing is counted

- The storefront's log says `Umami did not take a visit (ANALYTICS_URL): …`. `TypeError`: nothing answers
  at that address. `answered 400`: the site ID is not one of Umami's.
- No such line: is the browser a bot by its name? Umami leaves out search engines, and browsers run by
  tests.
- All visitors look like one: more than one proxy stands in front of the storefront (ADR 0047).

## The report of the steps

A visitor counts for a step when they did all steps before it, each at most seven days after the last. The
steps are found by the names in `apps/storefront/src/analytics/step-names.json`. After renaming one,
delete the report in Umami and run `pnpm analytics:setup` again; what was counted under the old name stays
under it.

## On a server

- The setup command works from any computer that reaches Umami: `UMAMI_URL`, `UMAMI_USER`, `UMAMI_PASSWORD`,
  `UMAMI_SITE_NAME` and `UMAMI_SITE_DOMAIN` (the shop's domain).
- **Delete what is older than a year.** Umami does not, and the privacy policy promises it. Run daily in
  Umami's database:

  ```sql
  BEGIN;
  DELETE FROM website_event WHERE created_at < now() - interval '1 year';
  DELETE FROM session s WHERE s.created_at < now() - interval '1 year'
    AND NOT EXISTS (SELECT 1 FROM website_event e WHERE e.session_id = s.session_id);
  COMMIT;
  ```

- A shop with legal texts of its own: its privacy policy must have the parts about statistics
  ([`shop-files.md`](shop-files.md)).

- Change the first password before the address can be reached from outside, and set an `APP_SECRET` of its
  own (`openssl rand -hex 32`): whoever has it can sign in as anybody.
- Give Umami a database user that can reach only its own database, never the shop's.
- Set `DISABLE_TELEMETRY=1`.
- Only administrators need its address; the shop's server reaches Umami inside the server's own network.
