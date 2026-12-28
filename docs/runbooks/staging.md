# Staging on AWS: turn it on, use a terminal, turn it off

Staging costs about 7 USD a day (ADR 0040), so it is on only while something is tested. Only the owner
runs the commands here. The real shop does not run on AWS (ADR 0043).

**Not tried yet:** there is no AWS account. The first run of all this is step 8k in #589.

## Once, before the first time

1. Follow `infra/README.md`: the AWS account, `infra/bootstrap`, the domain (`infra/dns`), the keys
   (`infra/secrets`) and the place for the images (`infra/registry`).
2. Put the settings into `infra/staging/terraform.tfvars` (`infra/README.md`).
3. For the terminal, install AWS's
   [Session Manager plugin](https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager-working-with-install-plugin.html).

4. Raise the budget alert, which would otherwise come on the third day (ADR 0040): in `infra/bootstrap`, set
   `monthly_budget_usd = 50` in `terraform.tfvars` and apply it as in `infra/README.md`.
5. On GitHub, prepare the release:
   - the environment `staging` with the secret `AWS_DEPLOY_ROLE` (`infra/README.md`, "The images");
   - in the same environment the secret `FORM_ACTIONS_KEY`, made with `openssl rand -base64 32`. Keep it:
     with a new one, forms opened before a release fail after it (ADR 0042);
   - under **Settings → Secrets and variables → Actions → Variables**, the repository variable
     `RELEASE_TO_STAGING` with the value `on`. Without it the workflow does nothing.
6. Confirm the addresses that staging may write to: yours, `STAFF_ALERT_EMAIL`, and those you order with. AWS
   sends each one a link. Emails to all others are refused, so a stranger never gets a test email.

   ```sh
   aws sesv2 create-email-identity --email-identity you@shop.example
   ```

7. Check that you hear about bounced emails. This address of AWS always bounces, and within a few minutes
   `alert_email` of `infra/dns` must get an email about it. If not, AWS lost the message without an error:
   the key's policy in `infra/dns/email.tf` is the first thing to look at.

   ```sh
   aws sesv2 send-email --from-email-address no-reply@staging.shop.example \
     --destination ToAddresses=bounce@simulator.amazonses.com \
     --configuration-set-name nodejs-shop-staging \
     --content 'Simple={Subject={Data=Test},Body={Text={Data=Test}}}'
   ```

## Turn it on

```sh
export AWS_PROFILE=shop-admin
aws sso login
cd infra/staging
terraform init -backend-config=backend.hcl
terraform plan -out=staging.tfplan      # read it before the next line
terraform apply staging.tfplan          # the database and Redis take 10 to 20 minutes
```

Nothing runs yet. Now [start a release](#release). It brings the images, makes the tables and the database's limited
user, and starts the four programs. Then [create the first admin](#create-the-first-admin).

The database is new each time, so the products and staff of the last time are gone.

## Release

While staging is on, each merge to `main` is released by itself once all its checks have passed. By hand:
**Actions → Release to staging → Run workflow**, with the branch `main`. Leave the version empty for the
newest commit. If a merge comes at the same moment, GitHub may cancel your waiting run: start it again.

The release stops the worker, updates the database, then starts the API, the worker and both sites.
If it fails, the run's summary says at which step:

- **Before the new API runs:** the old worker starts again and the shop stays as it was. What the database
  got stays.
- **The worker:** there is none until the next release. Emails, receipts and other jobs wait.
- **The storefront or the admin:** that site stays on its old version.

**To go back,** enter the version before, such as `v1.4.0`, or a commit. The workflow refuses if more than
one version came since then or if it is not safe ([release.md](release.md)); it does not touch the database.
The next merge brings the newest version again. To prevent that, set `RELEASE_TO_STAGING` to `off`
afterwards.

## Open a terminal

It is a task of its own, with the API's image, settings and keys. It stops by itself after an hour. The
running programs have no terminal. In `infra/staging`:

```sh
cluster=nodejs-shop-staging
task=$(aws ecs run-task --cluster $cluster --task-definition $cluster-operator \
  --launch-type FARGATE --enable-execute-command \
  --network-configuration "$(terraform output -raw operator_network)" \
  --query 'tasks[0].taskArn' --output text)
aws ecs wait tasks-running --cluster $cluster --tasks "$task"
aws ecs execute-command --cluster $cluster --task "$task" --container operator \
  --interactive --command sh
```

If it says that the agent is not running, wait half a minute and repeat the last command. When you are
done, type `exit` and stop the task:

```sh
aws ecs stop-task --cluster $cluster --task "$task" --query 'task.desiredStatus'
```

- What you type and see is not recorded. AWS keeps who opened a terminal and when.
- It uses the database as `shop_app`, so it cannot change tables.
- Never put a password into a command: `create-admin` asks for it.

| Command | What for |
|---|---|
| `node dist/users/create-admin.js` | [The first admin](first-admin.md) |
| `node dist/users/reset-second-factor.js` | [A lost phone](staff-second-factor.md) |
| `node dist/platform/queue/retry-failed-jobs.main.js` | [Failed jobs](money-problems.md) |
| `node dist/platform/outbox/requeue-events.main.js` | [Redis lost its data](money-problems.md) |
| `node dist/shipping/sync-directory.main.js` | Nova Poshta's branches now, instead of at 03:00 |
| `node dist/catalog/clean-photos.main.js` | Remove hidden data from stored photos |

### Create the first admin

In the terminal:

```sh
node dist/users/create-admin.js --email you@shop.example --first-name Ім’я --last-name Прізвище
```

Then sign in at `https://admin.staging.<your domain>` and set up the second factor.

## Something does not start

```sh
aws ecs describe-services --cluster $cluster --services api worker storefront admin \
  --query 'services[].{name:serviceName,running:runningCount,last:events[0].message}'
aws logs tail /nodejs-shop-staging/api --since 15m
```

- **"unable to pull secrets":** a secret has no value yet, or a name in it is wrong (`infra/README.md`).
- **"Invalid configuration" in the log:** the lines below it name the settings.
- The logs of one-off tasks are in `/nodejs-shop-staging/migration` and `/nodejs-shop-staging/operator`.

## Turn it off

Everything in it is deleted, the database and the photos included. The keys, the images and the domain
stay.

```sh
terraform destroy      # read the list before you answer "yes"
```

Then look at **Billing → Bills** the next day: staging's costs must have stopped.
