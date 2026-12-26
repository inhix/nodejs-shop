# Who may connect to whom (ADR 0041). Groups name each other, never address ranges, and each
# connection opens both ends: out of the caller, into the target. Everything else is refused.

locals {
  app_port = 3000 # EXPOSE in every Dockerfile

  groups = {
    public-load-balancer   = "Load balancer on the internet"
    internal-load-balancer = "Load balancer in front of the API, for the Next.js servers"
    storefront             = "Storefront tasks"
    admin                  = "Admin tasks"
    api                    = "API tasks"
    worker                 = "Worker tasks: nothing connects to them"
    migration              = "Database migrations, a one-off task"
    postgres               = "Database"
    redis                  = "Redis"
  }

  connections = [
    { from = "public-load-balancer", to = "storefront", port = local.app_port },
    { from = "public-load-balancer", to = "admin", port = local.app_port },
    { from = "public-load-balancer", to = "api", port = local.app_port }, # webhooks only
    { from = "storefront", to = "internal-load-balancer", port = 80 },
    { from = "admin", to = "internal-load-balancer", port = 80 },
    { from = "internal-load-balancer", to = "api", port = local.app_port },
    { from = "api", to = "postgres", port = 5432 },
    { from = "worker", to = "postgres", port = 5432 },
    { from = "migration", to = "postgres", port = 5432 },
    { from = "api", to = "redis", port = 6379 },
    { from = "worker", to = "redis", port = 6379 },
  ]
  connections_by_name = { for c in local.connections : "${c.from}-to-${c.to}" => c }

  # HTTPS out: payment, delivery and receipt providers, and what Fargate needs to start a task
  # (images from ECR, secrets, logs).
  tasks = toset(["storefront", "admin", "api", "worker", "migration"])
}

resource "aws_security_group" "this" {
  for_each = local.groups

  name        = "${var.name}-${each.key}"
  description = each.value
  vpc_id      = aws_vpc.this.id

  tags = { Name = "${var.name}-${each.key}" }
}

resource "aws_vpc_security_group_ingress_rule" "connection" {
  for_each = local.connections_by_name

  security_group_id            = aws_security_group.this[each.value.to].id
  referenced_security_group_id = aws_security_group.this[each.value.from].id
  description                  = "From ${each.value.from}"
  ip_protocol                  = "tcp"
  from_port                    = each.value.port
  to_port                      = each.value.port
}

resource "aws_vpc_security_group_egress_rule" "connection" {
  for_each = local.connections_by_name

  security_group_id            = aws_security_group.this[each.value.from].id
  referenced_security_group_id = aws_security_group.this[each.value.to].id
  description                  = "To ${each.value.to}"
  ip_protocol                  = "tcp"
  from_port                    = each.value.port
  to_port                      = each.value.port
}

# Port 80 only redirects to HTTPS (8b-2).
resource "aws_vpc_security_group_ingress_rule" "internet" {
  for_each = { http = 80, https = 443 }

  security_group_id = aws_security_group.this["public-load-balancer"].id
  description       = "From the internet, ${each.key}"
  cidr_ipv4         = "0.0.0.0/0"
  ip_protocol       = "tcp"
  from_port         = each.value
  to_port           = each.value
}

# Trivy wants fixed target addresses. Providers' and AWS's addresses can change without us noticing,
# and then payments would stop. Accepted by the repository owner on 2026-12-26 (#594), for this rule
# only.
#trivy:ignore:AWS-0104:exp:2027-06-26
resource "aws_vpc_security_group_egress_rule" "https" {
  for_each = local.tasks

  security_group_id = aws_security_group.this[each.key].id
  description       = "HTTPS to providers and AWS"
  cidr_ipv4         = "0.0.0.0/0"
  ip_protocol       = "tcp"
  from_port         = 443
  to_port           = 443
}
