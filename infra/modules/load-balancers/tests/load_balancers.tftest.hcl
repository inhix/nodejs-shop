# Runs without AWS credentials: with a mock provider, `apply` only computes values.

mock_provider "aws" {
  mock_resource "aws_acm_certificate" {
    defaults = {
      arn = "arn:aws:acm:eu-central-1:123456789012:certificate/00000000-0000-0000-0000-000000000000"
      domain_validation_options = [
        { domain_name = "shop.example", resource_record_name = "_1.shop.example", resource_record_type = "CNAME", resource_record_value = "v1.acm" },
        { domain_name = "www.shop.example", resource_record_name = "_2.www.shop.example", resource_record_type = "CNAME", resource_record_value = "v2.acm" },
        { domain_name = "admin.shop.example", resource_record_name = "_3.admin.shop.example", resource_record_type = "CNAME", resource_record_value = "v3.acm" },
        { domain_name = "api.shop.example", resource_record_name = "_4.api.shop.example", resource_record_type = "CNAME", resource_record_value = "v4.acm" },
      ]
    }
  }
}

# ARNs must look real, and differ, for the provider's own checks and for the comparisons below.
override_resource {
  target = aws_lb.public
  values = {
    arn      = "arn:aws:elasticloadbalancing:eu-central-1:123456789012:loadbalancer/app/public/1"
    dns_name = "public.elb.test"
    zone_id  = "ZPUBLIC"
  }
}

override_resource {
  target = aws_lb.internal
  values = {
    arn      = "arn:aws:elasticloadbalancing:eu-central-1:123456789012:loadbalancer/app/internal/2"
    dns_name = "internal.elb.test"
  }
}

override_resource {
  target = aws_lb_listener.https
  values = { arn = "arn:aws:elasticloadbalancing:eu-central-1:123456789012:listener/app/public/1/443" }
}

override_resource {
  target = aws_lb_target_group.this["storefront"]
  values = { arn = "arn:aws:elasticloadbalancing:eu-central-1:123456789012:targetgroup/storefront/1" }
}

override_resource {
  target = aws_lb_target_group.this["admin"]
  values = { arn = "arn:aws:elasticloadbalancing:eu-central-1:123456789012:targetgroup/admin/2" }
}

override_resource {
  target = aws_lb_target_group.this["api-webhooks"]
  values = { arn = "arn:aws:elasticloadbalancing:eu-central-1:123456789012:targetgroup/api-webhooks/3" }
}

override_resource {
  target = aws_lb_target_group.this["api-internal"]
  values = { arn = "arn:aws:elasticloadbalancing:eu-central-1:123456789012:targetgroup/api-internal/4" }
}

variables {
  name                   = "shop-test"
  vpc_id                 = "vpc-1"
  public_subnet_ids      = ["subnet-public-a", "subnet-public-b"]
  application_subnet_ids = ["subnet-app-a", "subnet-app-b"]
  security_group_ids     = { public-load-balancer = "sg-public", internal-load-balancer = "sg-internal" }
  domain_name            = "shop.example"
  zone_id                = "Z123"
}

run "each_load_balancer_is_in_its_place" {
  command = apply

  assert {
    condition     = !aws_lb.public.internal && toset(aws_lb.public.subnets) == toset(["subnet-public-a", "subnet-public-b"]) && toset(aws_lb.public.security_groups) == toset(["sg-public"])
    error_message = "The public load balancer must be in the public subnets with its own group."
  }

  assert {
    condition     = aws_lb.internal.internal && toset(aws_lb.internal.subnets) == toset(["subnet-app-a", "subnet-app-b"]) && toset(aws_lb.internal.security_groups) == toset(["sg-internal"])
    error_message = "The internal load balancer must not be reachable from the internet."
  }

  assert {
    condition     = alltrue([for lb in [aws_lb.public, aws_lb.internal] : lb.xff_header_processing_mode == "append" && lb.drop_invalid_header_fields])
    error_message = "Both must append the caller's address (ADR 0024) and drop invalid headers."
  }

  assert {
    condition     = aws_lb.public.enable_deletion_protection && aws_lb.internal.enable_deletion_protection
    error_message = "Deletion protection must be on unless an environment turns it off."
  }
}

run "visitors_get_https" {
  command = apply

  assert {
    condition = (
      aws_lb_listener.http.port == 80 &&
      aws_lb_listener.http.default_action[0].type == "redirect" &&
      aws_lb_listener.http.default_action[0].redirect[0].protocol == "HTTPS" &&
      aws_lb_listener.http.default_action[0].redirect[0].status_code == "HTTP_301"
    )
    error_message = "Plain HTTP must only redirect to HTTPS."
  }

  assert {
    condition     = aws_lb_listener.https.protocol == "HTTPS" && startswith(aws_lb_listener.https.ssl_policy, "ELBSecurityPolicy-TLS13-1-2-Res")
    error_message = "HTTPS must refuse everything older than TLS 1.2."
  }

  assert {
    condition = toset(concat([aws_acm_certificate.this.domain_name], tolist(aws_acm_certificate.this.subject_alternative_names))) == toset([
      "shop.example", "www.shop.example", "admin.shop.example", "api.shop.example",
    ])
    error_message = "The certificate must cover every address."
  }

  assert {
    condition = { for host, record in aws_route53_record.certificate : host => "${record.name} ${one(record.records)}" } == {
      "shop.example"       = "_1.shop.example v1.acm"
      "www.shop.example"   = "_2.www.shop.example v2.acm"
      "admin.shop.example" = "_3.admin.shop.example v3.acm"
      "api.shop.example"   = "_4.api.shop.example v4.acm"
    }
    error_message = "Each address must have its own validation record."
  }

  assert {
    condition = toset([for record in aws_route53_record.host : record.name]) == toset([
      "shop.example", "www.shop.example", "admin.shop.example", "api.shop.example",
    ]) && alltrue([for record in aws_route53_record.host : record.alias[0].name == "public.elb.test"])
    error_message = "Every address must point to the public load balancer."
  }
}

run "only_webhooks_of_the_api_are_public" {
  command = apply

  assert {
    condition     = aws_lb_listener.https.default_action[0].type == "fixed-response" && aws_lb_listener.https.default_action[0].fixed_response[0].status_code == "404"
    error_message = "What no rule takes must get a 404."
  }

  assert {
    condition = (
      aws_lb_listener_rule.webhooks.action[0].target_group_arn == aws_lb_target_group.this["api-webhooks"].arn &&
      flatten([for c in aws_lb_listener_rule.webhooks.condition : [for h in c.host_header : h.values]]) == ["api.shop.example"] &&
      flatten([for c in aws_lb_listener_rule.webhooks.condition : [for p in c.path_pattern : p.values]]) == ["/health/status", "/webhooks/*"]
    )
    error_message = "On the API's address only /webhooks/* and /health/status may reach the API."
  }

  assert {
    condition = { for name, rule in aws_lb_listener_rule.app : name => {
      host   = flatten([for c in rule.condition : [for h in c.host_header : h.values]])
      target = rule.action[0].target_group_arn
      } } == {
      storefront = { host = ["shop.example"], target = aws_lb_target_group.this["storefront"].arn }
      admin      = { host = ["admin.shop.example"], target = aws_lb_target_group.this["admin"].arn }
    }
    error_message = "Each app must answer on its own address."
  }

  assert {
    condition = (
      flatten([for c in aws_lb_listener_rule.www.condition : [for h in c.host_header : h.values]]) == ["www.shop.example"] &&
      aws_lb_listener_rule.www.action[0].redirect[0].host == "shop.example"
    )
    error_message = "www must redirect to the shop."
  }

  assert {
    condition     = aws_lb_listener.internal.load_balancer_arn == aws_lb.internal.arn && aws_lb_listener.internal.default_action[0].target_group_arn == aws_lb_target_group.this["api-internal"].arn
    error_message = "The whole API must be reachable only through the internal load balancer."
  }

  assert {
    condition     = alltrue([for rule in aws_lb_listener_rule.app : length(flatten([for c in rule.condition : [for s in c.source_ip : s.values]])) == 0])
    error_message = "Without a list, everybody may open the shop."
  }
}

run "health_checks" {
  command = apply

  assert {
    condition = { for name, group in aws_lb_target_group.this : name => group.health_check[0].path } == {
      storefront   = "/health/live"
      admin        = "/health/live"
      api-webhooks = "/health/ready"
      api-internal = "/health/ready"
    }
    error_message = "The API must be checked with its database, the apps without."
  }
}

run "a_list_closes_both_apps_but_not_the_webhooks" {
  command = apply

  variables {
    allowed_cidrs = ["203.0.113.7/32", "198.51.100.0/24"]
  }

  assert {
    condition = alltrue([
      for rule in aws_lb_listener_rule.app :
      toset(flatten([for c in rule.condition : [for s in c.source_ip : s.values]])) == toset(["203.0.113.7/32", "198.51.100.0/24"])
    ]) && length(aws_lb_listener_rule.app) == 2
    error_message = "Only listed addresses may open the storefront and the admin."
  }

  assert {
    condition     = length(flatten([for c in aws_lb_listener_rule.webhooks.condition : [for s in c.source_ip : s.values]])) == 0
    error_message = "Payment providers must reach the webhooks from any address."
  }
}

run "the_worker_may_only_refresh_the_storefront" {
  command = apply

  variables {
    allowed_cidrs = ["203.0.113.7/32"]
    worker_cidrs  = ["198.51.100.9/32"]
  }

  assert {
    condition = (
      flatten([for c in aws_lb_listener_rule.refresh[0].condition : [for h in c.host_header : h.values]]) == [var.domain_name] &&
      flatten([for c in aws_lb_listener_rule.refresh[0].condition : [for p in c.path_pattern : p.values]]) == ["/api/refresh"] &&
      flatten([for c in aws_lb_listener_rule.refresh[0].condition : [for s in c.source_ip : s.values]]) == ["198.51.100.9/32"] &&
      aws_lb_listener_rule.refresh[0].action[0].target_group_arn == aws_lb_target_group.this["storefront"].arn
    )
    error_message = "The worker's address must open nothing but the storefront's /api/refresh."
  }
}

run "refuses_more_ranges_than_a_rule_can_hold" {
  command = plan

  variables {
    allowed_cidrs = ["192.0.2.1/32", "192.0.2.2/32", "192.0.2.3/32", "192.0.2.4/32", "192.0.2.5/32"]
  }

  expect_failures = [var.allowed_cidrs]
}

run "refuses_an_empty_list" {
  command = plan

  variables {
    allowed_cidrs = []
  }

  expect_failures = [var.allowed_cidrs]
}

run "refuses_an_address_instead_of_a_domain" {
  command = plan

  variables {
    domain_name = "https://shop.example"
  }

  expect_failures = [var.domain_name]
}
