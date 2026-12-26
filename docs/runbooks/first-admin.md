# Create the first admin

Staff accounts are never created over HTTP: nobody can sign up as staff. An admin is created
(or an existing user promoted) with the `create-admin` command, which is in the API image.
After that, admins manage roles in the admin app (`PUT /admin/users/{id}/role`).

At the first sign-in the admin app has them set up a second factor, so have an authenticator app at
hand. Lost phone and recovery codes: [staff-second-factor.md](staff-second-factor.md).

## Locally

```sh
pnpm --filter @shop/api create-admin --email you@example.com --first-name Ім'я --last-name Прізвище
```

It builds the API, reads `DATABASE_URL` from the root `.env`, and asks for the password twice
without echoing it. The password follows the normal rules: 8–128 characters, not one
of the most common ones, and not in Have I Been Pwned's breach list. If HIBP does not answer, the
command stops without changing anything; try again later.

## Without a terminal (production, automation)

Pipe the password to stdin; it never appears in shell history, process lists or task
settings:

```sh
printf '%s' "$PASSWORD" | node dist/users/create-admin.js \
  --email owner@example.com --first-name Ім'я --last-name Прізвище --password-stdin
```

In AWS this runs as a one-off ECS task from the API image, with the password read from
Secrets Manager into stdin (the task definition is added in Phase 8).

## Promote an existing user

```sh
node dist/users/create-admin.js --email someone@example.com
printf '%s' "$PASSWORD" | node dist/users/create-admin.js --email someone@example.com --yes --password-stdin
```

A promoted user **gets a new password**, asked for twice at a terminal or read with
`--password-stdin`; their old one stops working (#93). Sign-up is public and the command does not
ask for a verified email, so the account may have been registered by someone else who knows its
current password. Tell the person their new password through a channel you trust.

Without `--yes`, it asks first; without a terminal it needs `--yes` and `--password-stdin`.
The user's sessions end, so they sign in again with the staff session lifetime (ADR 0012).
If the user changes while the command runs (someone signs up with the email, or an admin
changes their role), it stops without changing anything; run it again.

### Promoting through the admin API

`PUT /admin/users/{id}/role` promotes an existing account without touching its password. It
requires a verified email (#88, decision D1). Since #476 an email is verified only by someone who
both reads that mailbox and is signed in to the account (or has just set its password through an
emailed link), so a stranger's sign-up with a colleague's address cannot be promoted. Still check
that the address is really your colleague's.

## What it records

Every run that changes something writes audit entries with no actor and the request ID
`cli:create-admin`: `user.admin_created` for a new admin; `user.role_changed` and
`user.password_replaced` (no details about the password) for a promotion.

## Exit codes

| Code | Meaning |
|---|---|
| 0 | Created, promoted, or already an admin |
| 1 | Refused: passwords differ, password too short or breached, promotion not confirmed, the user changed while it ran |
| 2 | Wrong usage: missing or invalid option, no names (or names over 100 characters) for a new user, no way to read a password |
