# Create the first admin

Staff accounts are never created over HTTP: nobody can sign up as staff. An admin is created
(or an existing user promoted) with the `create-admin` command, which is in the API image.
After that, admins manage roles in the admin app (`PUT /admin/users/{id}/role`).

## Locally

```sh
pnpm --filter @shop/api create-admin --email you@example.com --first-name Ім'я --last-name Прізвище
```

It builds the API, reads `DATABASE_URL` from the root `.env`, and asks for the password twice
without echoing it. The password follows the normal rules: 8–128 characters, and not in Have
I Been Pwned's breach list (the check is skipped if HIBP cannot be reached).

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
node dist/users/create-admin.js --email someone@example.com --yes
```

Without `--yes`, it asks first; without a terminal and without `--yes`, it refuses. The
user's sessions end, so they sign in again with the staff session lifetime (ADR 0012).

## What it records

Every run that changes something writes an audit entry (`user.admin_created` or
`user.role_changed`) with no actor and the request ID `cli:create-admin`.

## Exit codes

| Code | Meaning |
|---|---|
| 0 | Created, promoted, or already an admin |
| 1 | Refused: passwords differ, password too short or breached, promotion not confirmed |
| 2 | Wrong usage: missing or invalid option, no names for a new user, no way to read a password |
