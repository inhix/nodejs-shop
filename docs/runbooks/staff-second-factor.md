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

## Every code from the app is wrong

The clock of their phone is off by more than half a minute: the codes are made from the time. Turn on
automatic date and time in the phone's settings, then enter the next code. A recovery code works
meanwhile.

## The alert "Хтось не може пройти двоетапний вхід"

Somebody entered 5 wrong codes on a colleague's account within 15 minutes. They know the password: the
code is only asked for after it. Ask the colleague, in person or by a call to a number you already
have; do not answer by email.

- **It was them:** wait up to 15 minutes, then try again. See above if every code is wrong.
- **It was not:** they set a new password at once (the link is in the alert), which signs them out
  everywhere. The other person did not get in. If the colleague used that password anywhere else, they
  change it there too.

There is one alert per lockout, so a second one 15 minutes later means that somebody is still trying.

## The alert "Хтось підбирає пароль працівника"

Somebody entered 50 or more wrong passwords on a colleague's account within an hour. Nobody is locked out,
and the password alone does not open the admin.

- **Has the colleague set up the second factor?** Until they have, whoever guesses the password can set
  up their own. They should do it now.
- **Is the password simple, or used elsewhere?** Then they set a new one (the link is in the alert).
- **Otherwise there is nothing to do.** The alert comes at most once an hour per account. If it goes on
  for days, block the addresses in front of the shop; the log lines with
  `staff_login_failures_across_ips` and `Sign-in failed` name them.

## They have neither

First make sure the request really comes from them, in person or by a call to a number you already
have. "I lost my phone" is what someone with a stolen password would say.

**Another admin** removes it on the person's page under "Користувачі".

**The only admin**: run the command where the API runs.

```sh
pnpm --filter @shop/api reset-second-factor --email you@example.com      # locally
node dist/users/reset-second-factor.js --email you@example.com --yes     # in the API image
```

It asks first; without a terminal it needs `--yes`. In AWS it runs as a one-off ECS task, like
`create-admin` (added in Phase 8).

It removes the second factor and the recovery codes, ends the password, and signs the person out
everywhere. They get an email with a link to set a new password, which works for an hour; after that,
"Забули пароль?" on the shop's sign-in page sends another. Then they sign in to the admin app, which
has them set up the new phone. They need their mailbox for this: without it, another admin or
`create-admin` gives them an account with another address. After 5 wrong codes the limit still counts for
up to 15 minutes, also while setting up again.

They also get an email about the change itself, as after every change of a second factor.

Audit entry: `second_factor.reset`, with no actor and the request ID `cli:reset-second-factor`.

## Changing the encryption key

`SECOND_FACTOR_KEY` encrypts everyone's authenticator secrets. To change it:

1. Move the old value to `SECOND_FACTOR_KEY_PREVIOUS`, set a new `SECOND_FACTOR_KEY`
   (`openssl rand -base64 32`), and restart every API instance.
2. Once all of them run with the new key, run this with the API's own environment. An instance that
   still has only the old key would write secrets with it again, and cannot read the moved ones.

   ```sh
   pnpm --filter @shop/api reseal-second-factors        # locally
   node dist/users/reseal-second-factors.js             # in the API image
   ```

3. When it says that `SECOND_FACTOR_KEY_PREVIOUS` can be removed (exit code 0), remove it and restart.

Exit code 1 lists people whose secret neither key opens: keep the previous key and check that it is the
right one. If the old key is lost, they sign in with a recovery code and choose "Перейти на інший
телефон", or have their second factor removed as above. Running it again is safe.

## Exit codes of reset-second-factor

| Code | Meaning |
|---|---|
| 0 | Removed, or there was none |
| 1 | Refused: no such user, or not confirmed |
| 2 | Wrong usage: missing or invalid option |
