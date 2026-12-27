# Infrastructure (Terraform)

AWS infrastructure as code, region `eu-central-1`. Decisions: ADR 0009 (Terraform) and
ADR 0010 (AWS access model) in `docs/adr/`.

| Stack         | Purpose                                                                                    | Applied by                                  |
| ------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------- |
| `bootstrap/`  | State bucket, cost budget and anomaly alerts, GitHub OIDC provider, read-only CI plan role | The repository owner, from a laptop, rarely |
| `staging/`    | Staging: on while something is tested, then destroyed (ADR 0040)                           | The repository owner                        |
| `production/` | An example of production, tested here. The real shop does not run on AWS (ADR 0043)        | Nobody                                      |
| `dns/`        | The domain's DNS zone, used by every environment, and staging's email                      | The repository owner, once                  |
| `secrets/`    | Empty places for the providers' keys, filled in the AWS console                            | The repository owner, once per environment  |
| `registry/`   | The apps' images, the last 10 releases of each, and the role that releases                 | The repository owner, once per environment  |

`modules/` holds what both environments share: `network/` (ADR 0041: subnets, NAT gateway, security
groups, records of refused connections), `load-balancers/` (both load balancers, certificate, host
name rules, DNS records), `database/` (Postgres and its passwords), `redis/`, `images/` (the
bucket for product photos, and CloudFront in front of it) and `services/` (the four programs on ECS, their settings, logs and rights). Phase 8 (#589) adds the rest step by step; until it is complete there is
no reason to apply `staging/`: it already costs money.

**Rules:** Claude Code and CI never run `terraform apply` or `destroy` (see CLAUDE.md). Changes
are reviewed in a PR first; `terraform plan` output is part of that review.

## Checks that run without AWS

From the repository root, with Docker running (the same pinned images as CI):

```sh
docker run --rm -v "$PWD:/repo" -w /repo hashicorp/terraform:1.17.2 fmt -check -recursive infra
docker run --rm -v "$PWD:/repo" -w /repo --entrypoint sh hashicorp/terraform:1.17.2 infra/check.sh
```

`check.sh` runs `init`, `validate` and `test` in every folder. The tests use a mock AWS provider:
they check the logic without credentials (private, versioned, encrypted state bucket; plan role
trusted only by this repository; who may connect to whom in the network). A new folder needs its
`.terraform.lock.hcl` committed; copy it from another folder, the provider version is the same. CI runs these plus tflint and a Trivy misconfiguration scan (`.github/workflows/terraform.yml`).

## One-time AWS account setup (owner, in the AWS console)

Do these once, in order. Nothing here is automated, because it happens before any credentials
exist.

1. **Create the AWS account** (or use an empty one). Use an email address only you control.
2. **Secure the root user**: strong unique password, **MFA** (a passkey or an authenticator
   app), no access keys. Fill in the alternate contacts (billing, operations, security). After
   this, sign in as root only for account-level emergencies.
3. **Billing**: in _Account_, enable _IAM user and role access to billing information_; in
   _Billing preferences_, turn on _Free Tier usage alerts_.
4. **AWS Organizations**: create an organization. This account becomes its management account;
   no other accounts are needed. It is free and is required for the next step.
5. **IAM Identity Center** (region `eu-central-1`): enable it, create a user for yourself with
   MFA, create a permission set based on `AdministratorAccess` (session duration: 4 hours), and
   assign it to your user in this account. Sign in through the AWS access portal from now on.
6. **Install locally**: AWS CLI v2, Terraform 1.17.x (for example `brew install
hashicorp/tap/terraform`), and optionally tflint.
7. **Configure the CLI** with short-lived credentials (no access keys):

   ```sh
   aws configure sso           # profile name: shop-admin, region: eu-central-1
   aws sso login --profile shop-admin
   aws sts get-caller-identity --profile shop-admin   # shows the account ID
   ```

## First apply of the bootstrap stack

The stack creates the bucket its own state should live in. So the first apply keeps state on
your laptop, then moves it into the bucket.

Before planning, check **Cost Management → Cost Anomaly Detection → Cost monitors** in the AWS
console. AWS allows one "AWS services" monitor per account, and Cost Explorer usually creates
it. If one is listed, copy its ARN into `services_monitor_arn` in `terraform.tfvars`; otherwise
the apply fails trying to create a second one.

```sh
cd infra/bootstrap
export AWS_PROFILE=shop-admin
cp terraform.tfvars.example terraform.tfvars        # put your alert email in it

# 1. Local state for the first run: an override file (git-ignored) replaces the S3 backend.
printf 'terraform {\n  backend "local" {}\n}\n' > backend_override.tf
terraform init
terraform plan -out=bootstrap.tfplan                # read it before applying
terraform apply bootstrap.tfplan

# 2. Move the state into the new bucket.
rm backend_override.tf
cp backend.hcl.example backend.hcl                  # put the bucket name from the output in it
terraform output state_bucket
terraform init -backend-config=backend.hcl -migrate-state   # answer "yes"
rm terraform.tfstate terraform.tfstate.backup       # now only in S3
```

Afterwards:

- **Confirm the alert emails.** AWS sends a subscription confirmation for Cost Anomaly
  Detection; budget alerts work without one.
- Run `terraform plan` once more: it must report _No changes_.
- Note the outputs `state_bucket` and `github_terraform_plan_role_arn`; the follow-up PR stores
  them as GitHub repository variables so CI can run `terraform plan` through OIDC.

Later changes: `terraform init -backend-config=backend.hcl`, then `plan`, review, `apply`.

## The domain, once

After the bootstrap stack, and before any environment:

1. In `infra/dns`, put `domain_name = "shop.example"` (your domain) and `alert_email` (yours) in `terraform.tfvars`. Create
   `backend.hcl` as for the bootstrap stack, then `terraform init -backend-config=backend.hcl`,
   `plan`, review, `apply`.
2. Enter the four servers of the output `name_servers` at the registrar where the domain was bought.
   **This replaces all DNS records the domain has there now**, email included: add the ones you still
   need to the zone first.
3. Wait until `dig NS shop.example +short` shows the four servers. This can take a day. Until
   then AWS cannot check the certificate, and applying an environment waits for it and then fails.
4. AWS sends `alert_email` a message with the subject "AWS Notification - Subscription Confirmation". Open
   its link, or you will not hear about bounced emails.
5. Staging's email works once AWS has found the new records, which can take three days. Then this shows
   `SUCCESS`:
   `aws sesv2 get-email-identity --email-identity staging.shop.example --query DkimAttributes.Status`

The zone cannot be destroyed by Terraform: a new one would get other name servers.

Staging needs these settings in its `terraform.tfvars`: `domain_name`, and `allowed_cidrs`, the one to
four address ranges that may open it (`["203.0.113.7/32"]` is a single address). Everybody else gets
a 404. Only the payment webhooks are open, and photos for anyone who knows their exact address. If your address changes, change the list and apply again.

`api_settings` are what only you know about the shop:

```hcl
api_settings = {
  NOVA_POSHTA_SENDER_REF         = "..." # these four: pnpm --filter @shop/api shipping:sender-refs
  NOVA_POSHTA_SENDER_CONTACT_REF = "..."
  NOVA_POSHTA_SENDER_CITY_REF    = "..."
  NOVA_POSHTA_SENDER_ADDRESS_REF = "..."
  NOVA_POSHTA_SENDER_PHONE       = "+380500000000"
  CHECKBOX_TAX_CODES             = ""      # empty: not taxable
  CHECKBOX_COD_RECEIPTS          = "false" # works on a real cash register only
  EMAIL_FROM                     = "no-reply@staging.shop.example"
  SUPPORT_EMAIL                  = "support@shop.example"
  STAFF_ALERT_EMAIL              = "staff@shop.example"
}
```

Customers can pay with the providers whose secrets are in `provider_secrets`. For the staff's requests to the
developer, set `requests_repository = "owner/name"` and add `github-requests` there.

Applying an environment starts nothing yet: its services have no copies until the first release.
How to turn staging on and off: [docs/runbooks/staging.md](../docs/runbooks/staging.md). A changed setting also reaches the shop only with the next release.

## The keys only you have, once per environment

`infra/secrets` creates an empty secret for each provider. Apply it as you did `infra/dns` (it needs
no `terraform.tfvars` for staging). Then, in the AWS console under **Secrets Manager**, open each
secret, choose _Retrieve secret value → Set secret value → Plaintext_ and enter JSON with the names
from its description, for example:

```json
{ "LIQPAY_PUBLIC_KEY": "...", "LIQPAY_PRIVATE_KEY": "..." }
```

- Staging gets the providers' **sandbox** keys, never the real ones.
- `encryption-keys`: make each value with `openssl rand -base64 32`, and keep a copy in your password
  manager. Without `SECOND_FACTOR_KEY` no staff member can sign in with their second factor.
- Never put a value into a Terraform file: it would end up in the state.

- An empty secret stops the services that need it from starting. So `anthropic` and `github-requests` are
  not in use until you add them to `provider_secrets` in the environment's `terraform.tfvars`.

## The images, once per environment

Apply `infra/registry` like `infra/dns` (no `terraform.tfvars` needed for staging), before the
environment that uses it. It keeps the images while staging is destroyed, for about 1 USD a month.

It also makes the role the release workflow uses (`deploy-role.tf`). Then, once, on GitHub under
**Settings → Environments**:

1. Create the environment `staging`.
2. Under **Deployment branches and tags**, choose _Selected branches_ and add `main`.
3. Add the environment secret `AWS_DEPLOY_ROLE` with the output `deploy_role_arn`. It is no password, but it
   contains the account number, and as a secret it does not show in the public logs.

The other settings of the release are in [docs/runbooks/staging.md](../docs/runbooks/staging.md).

## The database's passwords

Terraform makes them; nobody needs to know them. To replace them, raise `password_version` of the
`database` module by one and apply. The shop cannot reach the database from then until its services
are replaced and `setup-app-user` has run ([runbook](../docs/runbooks/database-user.md)), so do it at a
quiet hour. If the apply stops halfway, the database and the secrets may no longer match:
raise the number again and apply.

Redis has a `password_version` of its own, in the `redis` module, and changing it does not interrupt
the shop: the old password goes on working until the next change. Replace the services afterwards, so
that they use the new one. If the old one has leaked, raise the number a second time after that,
and replace the services once more.

The key with which the worker tells the storefront what staff changed is made by Terraform too. For a new
one, raise `secret_string_wo_version` in `modules/services/refresh-key.tf`, apply and make a release.

## Notes

- **State encryption** uses SSE-S3 (AWS-managed keys). A customer-managed KMS key is an
  accepted, dated exception in `.trivyignore` (Trivy `AWS-0132`), to revisit before
  production state exists.
- **The state bucket cannot be destroyed** by Terraform (`prevent_destroy`). Removing it is a
  deliberate, reviewed change.
- **Costs:** S3 storage for state is a few cents a month; Budgets (up to two), Cost Anomaly
  Detection, Organizations, Identity Center and the OIDC provider are free.
