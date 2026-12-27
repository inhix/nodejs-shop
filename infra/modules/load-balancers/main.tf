# The two load balancers of an environment (ADR 0041): the public one is the only way in, the
# internal one stands between the Next.js servers and the API.

locals {
  hosts = {
    storefront = var.domain_name
    www        = "www.${var.domain_name}"
    admin      = "admin.${var.domain_name}"
    api        = "api.${var.domain_name}"
  }

  # The API has two: a target group belongs to one load balancer only.
  # Health checks: the API's asks for Postgres too, so a copy that lost the database gets no
  # requests. The Next.js apps have only a liveness check.
  target_groups = {
    storefront   = { prefix = "store-", health = "/health/live" }
    admin        = { prefix = "admin-", health = "/health/live" }
    api-webhooks = { prefix = "apiwh-", health = "/health/ready" }
    api-internal = { prefix = "apiin-", health = "/health/ready" }
  }
}

# Being on the internet is this one's job. Accepted by the repository owner on 2026-12-26 (#598).
#trivy:ignore:AWS-0053:exp:2027-06-26
resource "aws_lb" "public" {
  name               = "${var.name}-public"
  load_balancer_type = "application"
  internal           = false
  subnets            = var.public_subnet_ids
  security_groups    = [var.security_group_ids["public-load-balancer"]]

  # The rate limits rest on this: the caller's address is appended, whatever the caller wrote
  # (ADR 0024).
  xff_header_processing_mode = "append"
  drop_invalid_header_fields = true
  enable_deletion_protection = var.deletion_protection
}

resource "aws_lb" "internal" {
  name               = "${var.name}-internal"
  load_balancer_type = "application"
  internal           = true
  subnets            = var.application_subnet_ids
  security_groups    = [var.security_group_ids["internal-load-balancer"]]

  xff_header_processing_mode = "append"
  drop_invalid_header_fields = true
  enable_deletion_protection = var.deletion_protection
}

resource "aws_lb_target_group" "this" {
  for_each = local.target_groups

  name_prefix = each.value.prefix
  vpc_id      = var.vpc_id
  target_type = "ip" # Fargate tasks have no instance to point at
  port        = 3000
  protocol    = "HTTP"

  # A stopping task gets this long to finish requests; ours take seconds. The default is 300.
  deregistration_delay = 30

  health_check {
    path                = each.value.health
    matcher             = "200"
    interval            = 15
    timeout             = 5
    healthy_threshold   = 2
    unhealthy_threshold = 3
  }

  tags = { Name = "${var.name}-${each.key}" }

  lifecycle {
    create_before_destroy = true # a listener rule cannot lose its target group
  }
}

# --- Listeners ---

resource "aws_lb_listener" "http" {
  load_balancer_arn = aws_lb.public.arn
  port              = 80
  protocol          = "HTTP"

  default_action {
    type = "redirect"

    redirect {
      port        = "443"
      protocol    = "HTTPS"
      status_code = "HTTP_301"
    }
  }
}

# Answers 404 to everything no rule below takes: unknown host names, the API's other paths, and
# staging's visitors who are not on the list.
resource "aws_lb_listener" "https" {
  load_balancer_arn = aws_lb.public.arn
  port              = 443
  protocol          = "HTTPS"
  ssl_policy        = "ELBSecurityPolicy-TLS13-1-2-Res-PQ-2025-09" # TLS 1.2 and 1.3, AWS's recommendation
  certificate_arn   = aws_acm_certificate_validation.this.certificate_arn

  default_action {
    type = "fixed-response"

    fixed_response {
      content_type = "text/plain"
      message_body = "Not found"
      status_code  = "404"
    }
  }
}

# All of the API that outsiders reach: payment providers, and an uptime service (one exact path that
# says only what is up or down).
resource "aws_lb_listener_rule" "webhooks" {
  listener_arn = aws_lb_listener.https.arn
  priority     = 10

  action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.this["api-webhooks"].arn
  }

  condition {
    host_header {
      values = [local.hosts.api]
    }
  }

  condition {
    path_pattern {
      values = ["/webhooks/*", "/health/status"]
    }
  }
}

resource "aws_lb_listener_rule" "www" {
  listener_arn = aws_lb_listener.https.arn
  priority     = 20

  action {
    type = "redirect"

    redirect {
      host        = local.hosts.storefront
      status_code = "HTTP_301" # path and query stay
    }
  }

  condition {
    host_header {
      values = [local.hosts.www]
    }
  }
}

resource "aws_lb_listener_rule" "app" {
  for_each = { storefront = 30, admin = 40 }

  listener_arn = aws_lb_listener.https.arn
  priority     = each.value

  action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.this[each.key].arn
  }

  condition {
    host_header {
      values = [local.hosts[each.key]]
    }
  }

  dynamic "condition" {
    for_each = var.allowed_cidrs == null ? [] : [var.allowed_cidrs]

    content {
      source_ip {
        values = condition.value
      }
    }
  }
}

# The worker tells the storefront at its public address what staff changed (#643). allowed_cidrs names
# people, not our own network, so it gets this one path. The storefront checks a key as well.
resource "aws_lb_listener_rule" "refresh" {
  count = length(var.worker_cidrs) > 0 ? 1 : 0

  listener_arn = aws_lb_listener.https.arn
  priority     = 50

  action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.this["storefront"].arn
  }

  condition {
    host_header {
      values = [local.hosts.storefront]
    }
  }

  condition {
    path_pattern {
      values = ["/api/refresh"]
    }
  }

  condition {
    source_ip {
      values = var.worker_cidrs
    }
  }
}

# HTTPS ends at the public load balancer. From here on requests stay inside the VPC, between groups
# that accept only each other. Accepted by the repository owner on 2026-12-26 (#598).
#trivy:ignore:AWS-0054:exp:2027-06-26
resource "aws_lb_listener" "internal" {
  load_balancer_arn = aws_lb.internal.arn
  port              = 80
  protocol          = "HTTP"

  default_action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.this["api-internal"].arn
  }
}
