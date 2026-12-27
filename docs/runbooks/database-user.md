# The database user of the API

Two users share the database (ADR 0040):

- **The owner** of the tables runs the migrations and nothing else.
- **`shop_app`** is for the API and the worker. It reads and changes rows, but cannot create, change,
  empty or remove a table. In the audit log and the orders' status history it can only read and add.

So someone who gets into the API cannot destroy the tables or cover their tracks.
On your own computer the API uses the owner; the integration tests run it as `shop_app`.

## Create it, or change its password

After the first migration, with the same database in both addresses:

| Variable | Value |
|---|---|
| `DATABASE_URL` | The owner's, as for the migrations |
| `APP_DATABASE_URL` | The same address with `shop_app` and its password: later `DATABASE_URL` of the API and the worker |

```sh
node dist/database/setup-app-user.js              # in the API image
pnpm --filter @shop/api setup-app-user            # from the repository
```

- Pass both as environment variables from the server's secrets, never typed on the command line, where
  the shell keeps them.
- The password needs at least 16 characters; `openssl rand -hex 24` makes a good one.
- It ends with a login as `shop_app`, so "is ready" means that the address, the certificate and the
  password work.
- It is safe to run again. Tables of later migrations get their rights by themselves, as long as the
  same owner runs them.

**To change the password,** run it with the new one, then restart the API and the worker with the new
address. Open connections keep working; new ones with the old password fail until the restart, so do
it at a quiet hour.

## A new append-only table

Add it to `APPEND_ONLY_TABLES` in `apps/api/src/database/app-user.ts` in the same PR as its trigger
(`<table>_append_only`); a test fails otherwise. Run the command again after that migration.

## An encrypted connection

Add `?sslmode=verify-full&sslrootcert=<file>` to both addresses. The API then connects only to a
server whose certificate comes from an authority in that file. The image has the file for Amazon RDS
in `eu-central-1` (`/app/certs/aws-rds-eu-central-1.crt`), and Terraform adds both settings itself. A
Postgres on the same machine, reachable only from there, does not need them.
