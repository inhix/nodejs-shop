# Staff second factor: a lost phone

Every staff and admin account needs a second factor (ADR 0037). The admin app asks for it right after
the first sign-in with the password; later it can be moved to another phone under "Безпека".

## They still have a recovery code

Sign in with the password, choose "Немає телефону? Введіть резервний код", and enter one. Then, under
"Безпека", choose "Перейти на інший телефон": the lost phone's codes and the old recovery codes stop
working. It asks for the password, not for a code from the old phone.

## The set-up failed, but the admin asks for a code

The answer got lost after the second factor was turned on. The code is in the entry they just added to
the authenticator app, so it must not be deleted. Sign in with it, then get new recovery codes under
"Безпека" ("Нові резервні коди"): the first ones were never shown. If the entry is already deleted,
they have neither a phone nor a recovery code: see below.

## They have neither

First make sure the request really comes from them, in person or by a call to a number you already
have. "I lost my phone" is what someone with a stolen password would say.

**Another admin** removes it with `DELETE /admin/users/{id}/second-factor`. The button comes with
the admin's users page (#323, step 6f); until then use the command below.

**The only admin**, or anyone until that button exists: run the command where the API runs.

```sh
pnpm --filter @shop/api reset-second-factor --email you@example.com      # locally
node dist/users/reset-second-factor.js --email you@example.com --yes     # in the API image
```

It asks first; without a terminal it needs `--yes`. In AWS it runs as a one-off ECS task, like
`create-admin` (added in Phase 8).

It removes the second factor and the recovery codes, and signs the person out everywhere. At
their next sign-in the admin app has them set it up again; until then whoever knows the password
could do it instead, so they should do it at once. If the phone was stolen, or
someone else may know the password, they change it too. After 5 wrong codes the limit still counts for
up to 15 minutes, also while setting up again.

They get an email about it, as after every change of a second factor.

Audit entry: `second_factor.reset`, with no actor and the request ID `cli:reset-second-factor`.

## Exit codes

| Code | Meaning |
|---|---|
| 0 | Removed, or there was none |
| 1 | Refused: no such user, or not confirmed |
| 2 | Wrong usage: missing or invalid option |
