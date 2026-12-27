# The shop's four programs on ECS (ADR 0040). So far: the cluster, their logs and their rights.

locals {
  # What each program is given: of the database's two users always the limited one. The API and the worker check the same settings at start, so both need
  # the providers' keys; only the API talks to the staff's helper and to GitHub.
  worker_secrets = ["database-app", "redis", "encryption-keys", "monobank", "liqpay", "nova-poshta", "checkbox"]
  services = {
    api        = { image = "api", secrets = concat(local.worker_secrets, ["anthropic", "github-requests"]) }
    worker     = { image = "api", secrets = local.worker_secrets }
    storefront = { image = "storefront", secrets = [] }
    admin      = { image = "admin", secrets = [] }
  }

  # A provider the environment does not use has no secret.
  service_secret_arns = {
    for service, needs in local.services :
    service => [for name in needs.secrets : var.secret_arns[name] if contains(keys(var.secret_arns), name)]
  }
}

resource "aws_ecs_cluster" "this" {
  name = var.name

  # About 0.30 USD per value and month. Step 8i decides which numbers are worth it.
  setting {
    name  = "containerInsights"
    value = "disabled"
  }
}

resource "aws_cloudwatch_log_group" "service" {
  for_each = local.services

  name              = "/${var.name}/${each.key}"
  retention_in_days = var.log_retention_days
}
