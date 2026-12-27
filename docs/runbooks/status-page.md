# Status page: hear about it when the shop stops working

`https://api.shop.example/health/status` answers **200** while everything works and **503** when somebody
has to look. It says only what is `up` or `down`, so anyone may read it. An outside service opens it every
few minutes and writes to you when it turns red.

A failed job emails the staff and an error is reported (`errors.md`). But a worker that has stopped can do
neither: orders still come in, while emails, receipts and refunds wait without anybody noticing.

## Turn it on

1. Make an account at an uptime service, for example UptimeRobot or Better Stack. Some free plans exclude
   businesses, so read the terms. It must not run on the shop's own server: it would stop together with
   the shop.
2. Watch three addresses, every five minutes or more often:
   - `https://api.shop.example/health/status`: the API, the database, Redis and the worker;
   - `https://shop.example/`: the storefront;
   - `https://admin.shop.example/health/live`: the admin.
3. Have it write to you after **two** failures in a row, so that one lost request wakes nobody.
4. Try it once: stop the worker. The page turns red after about three minutes. Start it again and it turns green
   within one.

On the shop's own server, the web server in front of the API must let `/health/status` through from outside,
beside `/webhooks/*`. On AWS staging it does already.

## It is red

Open the address and look at `checks`:

| `down` | What it means | What to do |
| --- | --- | --- |
| `postgres` | The database does not answer. The shop cannot sell. | Look at the database first: is it running, is its disk full? `events` is then `down` too. |
| `redis` | Redis does not answer. Customers can still order, but no job runs. | Start Redis. `worker` is then `down` too, for up to a minute after Redis is back. |
| `worker` | No worker has been well for three minutes. | Is it running? If not, its last log line says why it stopped. If it is, search its log for "leaves no sign of life": the line lists what it lacks. |
| `events` | Something that happened, such as an order, has waited five minutes for its emails and receipts. | If `worker` is `down`, start with that. Otherwise search the worker's log for "could not be queued" and "Outbox relay". |

**No answer at all:** the API or the server is down, or the domain or its certificate is.

Nothing is lost meanwhile: what waited is done once the worker runs again.

## What it does not show

- A job that failed for good: the staff get an email.
- A slow shop, or jobs that run but fall behind.
