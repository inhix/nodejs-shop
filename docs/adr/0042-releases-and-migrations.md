# 0042. Releases and database migrations on AWS

- Status: Accepted
- Date: 2026-12-26

## Context

A release changes four services and often the database. Two rules already hold everywhere: migrations
are a separate step, never run on startup (CLAUDE.md), and the worker stops first, because an old
worker marks events it does not know as published (#433 R5, `docs/runbooks/demo-environment.md`).

GitHub Actions had a read-only role for planning; roles that change something were left to this
phase (ADR 0009, ADR 0010).

## Decision

**What starts a release**

- **Staging:** every merge to `main` whose CI passed. If staging is off, the workflow says so and
  ends without an error.
- **Production** (in the private copy): a version tag, then the owner's approval in a protected
  GitHub environment.
  *Amended by #623, 2026-12-26:* the real shop does not run on AWS. It keeps the order below and the
  rules for migrations and for going back, on its own server (ADR 0043). The rest holds for staging.

**What is released.** The images CI built, scanned and pushed for that commit, named by digest. An
environment never builds its own.

**The order.** Each step must succeed before the next one starts:

1. Stop the worker, and wait until it is gone. It has 120 seconds, Fargate's maximum, to finish its jobs.
2. Run the migrations as a one-off ECS task from the new API image.
3. Update the API and wait until AWS calls its rollout complete, which includes the health checks.
4. Start the worker with the new version.
5. Update the storefront and the admin.

If the migrations fail they roll back together (except files marked `no-transaction`). The workflow
starts the old worker again and stops there.

**Migrations keep the running version working.** Between steps 2 and 3 the old API runs on the new
tables. A change that removes or renames something is split over two releases: the first adds the new
thing and uses it, the next removes the old one. Indexes on large tables use
`CREATE INDEX CONCURRENTLY` in a `no-transaction` file (`src/database/migrator.ts`).

**Going back.** With its deployment circuit breaker on, ECS returns a service to its last version by
itself when new tasks do not become healthy. Going back by hand means releasing an earlier image
again, at most one release back and never across a migration that says otherwise. The database is
never migrated backwards; the fix is a new release. The version that runs can always be released
again; if `main` has newer migrations, that release runs none (#686).

**Who may change what**

- A **deploy role** per environment, assumed through OIDC only from that GitHub environment. It may
  push images, register task definitions, run the migration task and update the four services. It
  may pass only the roles of these tasks to ECS.
- **Terraform is applied by the owner**, from a laptop, after reading the plan. CI gets no role for
  it. Terraform creates the ECS services but ignores which task definition they run; that belongs to
  the release workflow.
- **Terraform plans** are made by the owner too. The read-only role for plans in CI was never used and is
  gone (#678, ADR 0010).

## Consequences

- The shop stays open during a release. Emails and receipts are late by its length.
- The release workflow, not Terraform, knows the running version. Settings and secrets of a task
  are in Terraform, so changing one takes both: Terraform, then a release.
- A new secret value reaches a task only when the task is replaced.
- Splitting a rename over two releases is more work than one migration.

## Alternatives considered

- **Blue/green releases:** a second full set of tasks and an instant way back. It does not help with
  the shared database, which is the hard part here, and it is more to run.
- **Migrations when the API starts:** no extra step, but two tasks would start together and a failed
  migration would look like a failed start.
- **Terraform deploys the images:** one tool, but every release would need the owner's laptop or a
  CI role that can change all infrastructure.
- **CI applies Terraform behind an approval:** common in teams. Rejected because one person does both,
  and such a role is the most valuable thing an attacker could find in a public repository.

## Amendments

- **2026-12-27 (#589, step 8d): forms opened before a release keep working after it.** Next.js names each
  form action with an ID made from a key, and makes a new key for every build. A customer who opened
  the checkout before a release would then get an error on "Order". So both sites are built with a
  fixed key: `docker build --secret id=form_actions_key,env=FORM_ACTIONS_KEY --build-arg
  FORM_ACTIONS_KEY_NAME=staging-1`, made once per environment with `openssl rand -base64 32`. Tried with two builds: without the key none of the 23
  IDs stayed the same, with it all did.
  - Docker's cache ignores which secret a build had. Two environments built from one commit would
    share the first one's key, so the key has a name that Docker does compare. A new key gets a new
    name. A build with only one of the two stops, unless Docker has that step cached. So CI also
    compares the key in the finished image, and the release does the same (step 8g).
  - The key ends up inside the image, so the images stay in a private registry. It protects no
    customer data: the shop's actions check the session and every input themselves.
  - An action that a release removes or renames still fails in an open page. So the old name stays for
    one release, as with the database.
- **2026-12-27 (#655, step 8g): what a version is.** `vMAJOR.MINOR.PATCH`: something new in the shop raises
  the middle number, anything else the last one, and the owner alone the first. The owner chose this over
  dates (`v2027.01.1`). A workflow started by hand drafts the release from the newest commit on `main`, only
  if every check passed on it; the owner publishes it ([runbook](../runbooks/release.md)).
  - A script writes the notes and decides whether going back is safe. It lets only database changes
    pass that it knows as harmless, so what it has never seen counts as unsafe. It cannot see everything:
    whoever changes an event's payload or the meaning of a value marks the PR title with `!`.
  - Considered: a library such as semantic-release or release-please. They number and list changes, but
    know nothing about settings, migrations and going back, which are the reason for these notes.
- **2026-12-27 (#658, step 8g): the deploy role** (`infra/registry/deploy-role.tf`). It can be used only by a
  job on `main` in the GitHub environment `staging`; AWS checks both. It has no right to delete, to read
  secrets directly, to read logs, or to open a terminal.
  - What remains: whoever controls a release controls staging. They could release a program that prints
    its own secrets, and the migration's include the database's owner. No rights can prevent that, because
    running new code is what a release is. So `main` is what has to be protected, and staging has only
    sandbox keys and made-up data.
- **2026-12-27 (#661, step 8g): the release to staging** (`.github/workflows/release-staging.yml`,
  `scripts/release-staging.mjs`). Four things differ from the decision above:
  - **The release builds the images itself**, on ARM as the tasks on ECS; CI builds for Intel. Both use the
    same checks (`.github/actions/image`), and only an image that passed them is uploaded. So staging's key
    for form actions never reaches the normal CI.
  - **An image is named by its commit**, not by digest. The registry refuses to change a tag, so it is as
    exact, and the running commit can be read from it.
  - **A new worker that does not start is not replaced by the old one.** Beside the new API, the old one
    would mark events it does not know as sent. Without a worker they wait in the outbox.
  - **Going back** starts the sites first and the API last, because a site needs an API at least as new as
    itself. Whether it is safe is decided against all of `main`, as the database may already have it.
  - The script calls the AWS command line, which GitHub's machines have, instead of an SDK. The only new
    dependency is `aws-actions/configure-aws-credentials`, AWS's own action, for signing in.
