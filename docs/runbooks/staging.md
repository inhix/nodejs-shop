# Staging on AWS: turn it on, use a terminal, turn it off

Staging costs about 7 USD a day (ADR 0040), so it is on only while something is tested. Only the owner
runs the commands here. The real shop does not run on AWS (ADR 0043).

**Not possible yet:** the release workflow (step 8g in #589) brings the images and starts the programs.
Until it exists, staging would cost money and show nothing.

## Once, before the first time

1. Follow `infra/README.md`: the AWS account, `infra/bootstrap`, the domain (`infra/dns`), the keys
   (`infra/secrets`) and the place for the images (`infra/registry`).
2. Put the settings into `infra/staging/terraform.tfvars` (`infra/README.md`).
3. For the terminal, install AWS's
   [Session Manager plugin](https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager-working-with-install-plugin.html).

## Turn it on

```sh
export AWS_PROFILE=shop-admin
aws sso login
cd infra/staging
terraform init -backend-config=backend.hcl
terraform plan -out=staging.tfplan      # read it before the next line
terraform apply staging.tfplan          # the database and Redis take 10 to 20 minutes
```

Nothing runs yet. Now start a release. It brings the images, makes the tables and the database's limited
user, and starts the four programs. Then [create the first admin](#create-the-first-admin).

The database is new each time, so the products and staff of the last time are gone.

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
