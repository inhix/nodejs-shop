# Visits and the steps to an order (Umami)

Why and what is counted: [ADR 0047](../adr/0047-analytics.md). Off unless the storefront has
`ANALYTICS_URL` and `ANALYTICS_SITE_ID`.

## On your computer

1. `pnpm infra:analytics` starts Umami on <http://127.0.0.1:3013>, with a Postgres of its
   own. The first start takes about a minute.
2. Sign in as `admin` with the password `umami`, and change it under the profile. The language is there too.
3. Add a website: any name, the domain `localhost` (Umami takes no IP address). Copy its **Website ID**.
4. Put both into `.env` and restart `pnpm dev`:

   ```sh
   ANALYTICS_URL=http://127.0.0.1:3013
   ANALYTICS_SITE_ID=<the ID>
   ```

5. Open some pages of the shop. They appear in Umami within seconds; the steps are under Events:
   «Відкрили товар», «Додали в кошик», «Почали оформлення», «Замовили».

`pnpm infra:down` stops it, `pnpm infra:reset` deletes its data with everything else.

## Nothing is counted

- The storefront's log says `Umami did not take a visit (ANALYTICS_URL): …`. `TypeError`: nothing answers
  at that address. `answered 400`: the site ID is not one of Umami's.
- No such line: is the browser a bot by its name? Umami leaves out search engines, and browsers run by
  tests.
- All visitors look like one: more than one proxy stands in front of the storefront (ADR 0047).

## On a server

- Change the first password before the address can be reached from outside, and set an `APP_SECRET` of its
  own (`openssl rand -hex 32`): whoever has it can sign in as anybody.
- Give Umami a database user that can reach only its own database, never the shop's.
- Set `DISABLE_TELEMETRY=1`.
- Only administrators need its address; the shop's server reaches Umami inside the server's own network.
