# Runs without AWS credentials: with a mock provider, `apply` only computes values.

mock_provider "aws" {
  mock_data "aws_caller_identity" {
    defaults = { account_id = "123456789012" }
  }

  mock_data "aws_region" {
    defaults = { region = "eu-central-1" }
  }

  mock_resource "aws_cloudwatch_log_group" {
    defaults = { arn = "arn:aws:logs:eu-central-1:123456789012:log-group:/shop-test/vpc-refused-connections" }
  }

  mock_resource "aws_iam_role" {
    defaults = { arn = "arn:aws:iam::123456789012:role/shop-test-vpc-flow-logs" }
  }
}

variables {
  name       = "shop-test"
  cidr_block = "10.99.0.0/16"
}

run "subnets_do_not_overlap_and_span_two_zones" {
  command = apply

  assert {
    condition = {
      public      = { for zone, subnet in aws_subnet.public : zone => subnet.cidr_block }
      application = { for zone, subnet in aws_subnet.application : zone => subnet.cidr_block }
      data        = { for zone, subnet in aws_subnet.data : zone => subnet.cidr_block }
      } == {
      public      = { "eu-central-1a" = "10.99.0.0/24", "eu-central-1b" = "10.99.1.0/24" }
      application = { "eu-central-1a" = "10.99.16.0/20", "eu-central-1b" = "10.99.32.0/20" }
      data        = { "eu-central-1a" = "10.99.8.0/24", "eu-central-1b" = "10.99.9.0/24" }
    }
    error_message = "Unexpected subnets."
  }

  assert {
    condition     = alltrue([for subnet in aws_subnet.public : !subnet.map_public_ip_on_launch])
    error_message = "Nothing gets a public address just by starting in a public subnet."
  }

  assert {
    condition     = output.trusted_proxy_cidrs == ["10.99.0.0/24", "10.99.1.0/24", "10.99.16.0/20", "10.99.32.0/20"]
    error_message = "TRUST_PROXY must be the public and application subnets, and nothing else."
  }
}

run "only_public_and_application_subnets_reach_the_internet" {
  command = apply

  assert {
    condition = alltrue([
      for association in aws_route_table_association.data : association.route_table_id == aws_route_table.data.id
    ]) && length(aws_route_table_association.data) == 2
    error_message = "Both data subnets must use the data route table."
  }

  assert {
    condition = length(aws_route_table.data.route) == 0 && !contains(
      concat([aws_route.public_internet.route_table_id], [for route in aws_route.application_internet : route.route_table_id]),
      aws_route_table.data.id,
    )
    error_message = "The data subnets must have no route to the internet."
  }

  assert {
    condition     = !contains(aws_vpc_endpoint.s3.route_table_ids, aws_route_table.data.id)
    error_message = "The data subnets need no way to S3."
  }

  assert {
    condition     = alltrue([for route in aws_route.application_internet : route.gateway_id == null])
    error_message = "Tasks go out through the NAT gateway, never directly."
  }

  assert {
    condition     = length(aws_nat_gateway.this) == 1 && aws_nat_gateway.this["eu-central-1a"].subnet_id == aws_subnet.public["eu-central-1a"].id
    error_message = "One NAT gateway, in a public subnet."
  }
}

run "a_nat_gateway_per_zone_when_asked" {
  command = apply

  variables {
    nat_gateway_per_zone = true
  }

  assert {
    condition = length(aws_nat_gateway.this) == 2 && alltrue([
      for zone, route in aws_route.application_internet : route.nat_gateway_id == aws_nat_gateway.this[zone].id
    ])
    error_message = "Each zone must use its own NAT gateway."
  }
}

run "only_the_connections_of_adr_0041" {
  command = apply

  # Read back from the rules themselves, not from the table they are made of.
  assert {
    condition = toset([
      for rule in aws_vpc_security_group_ingress_rule.connection : join(" ", [
        one([for name, group in aws_security_group.this : name if group.id == rule.referenced_security_group_id]),
        "->",
        one([for name, group in aws_security_group.this : name if group.id == rule.security_group_id]),
        "${rule.from_port}-${rule.to_port}",
      ])
      ]) == toset([
      "public-load-balancer -> storefront 3000-3000",
      "public-load-balancer -> admin 3000-3000",
      "public-load-balancer -> api 3000-3000",
      "storefront -> internal-load-balancer 80-80",
      "admin -> internal-load-balancer 80-80",
      "internal-load-balancer -> api 3000-3000",
      "api -> postgres 5432-5432",
      "worker -> postgres 5432-5432",
      "migration -> postgres 5432-5432",
      "api -> redis 6379-6379",
      "worker -> redis 6379-6379",
    ])
    error_message = "A connection was added or removed: change ADR 0041 first."
  }

  # The caller's side must allow the same, or the connection fails.
  assert {
    condition = alltrue([
      for name, rule in aws_vpc_security_group_egress_rule.connection : (
        rule.security_group_id == aws_vpc_security_group_ingress_rule.connection[name].referenced_security_group_id &&
        rule.referenced_security_group_id == aws_vpc_security_group_ingress_rule.connection[name].security_group_id &&
        rule.from_port == aws_vpc_security_group_ingress_rule.connection[name].from_port &&
        rule.to_port == aws_vpc_security_group_ingress_rule.connection[name].to_port
      )
    ]) && length(aws_vpc_security_group_egress_rule.connection) == length(aws_vpc_security_group_ingress_rule.connection)
    error_message = "Both ends of a connection must match."
  }

  assert {
    condition = alltrue([
      for rule in aws_vpc_security_group_ingress_rule.internet : rule.security_group_id == aws_security_group.this["public-load-balancer"].id
    ]) && toset([for rule in aws_vpc_security_group_ingress_rule.internet : "${rule.from_port}-${rule.to_port}"]) == toset(["80-80", "443-443"])
    error_message = "Only the public load balancer accepts connections from the internet, on ports 80 and 443."
  }

  assert {
    condition = (
      toset([for rule in aws_vpc_security_group_egress_rule.https : rule.security_group_id]) ==
      toset([for name in ["storefront", "admin", "api", "worker", "migration"] : aws_security_group.this[name].id]) &&
      alltrue([for rule in aws_vpc_security_group_egress_rule.https : rule.from_port == 443 && rule.to_port == 443])
    )
    error_message = "Only tasks go out to the internet, and only over HTTPS."
  }
}

run "refused_connections_are_recorded" {
  command = apply

  assert {
    condition     = aws_flow_log.refused.traffic_type == "REJECT" && aws_flow_log.refused.vpc_id == aws_vpc.this.id
    error_message = "Refused connections in this VPC must be recorded."
  }

  assert {
    condition     = aws_cloudwatch_log_group.flow.retention_in_days == 14
    error_message = "Network records are deleted after 14 days."
  }

  assert {
    condition     = jsondecode(aws_iam_role.flow.assume_role_policy).Statement[0].Condition.StringEquals["aws:SourceAccount"] == "123456789012"
    error_message = "Only this account's flow logs may use the role."
  }

  assert {
    condition = toset(flatten([
      for statement in jsondecode(aws_iam_role_policy.flow.policy).Statement : statement.Action
    ])) == toset(["logs:CreateLogStream", "logs:DescribeLogGroups", "logs:DescribeLogStreams", "logs:PutLogEvents"])
    error_message = "AWS records nothing without these rights, and says nothing about it."
  }
}

run "refuses_a_single_zone" {
  command = plan

  variables {
    zones = ["eu-central-1a"]
  }

  expect_failures = [var.zones]
}

run "refuses_a_range_too_small_for_the_subnets" {
  command = plan

  variables {
    cidr_block = "10.99.0.0/20"
  }

  expect_failures = [var.cidr_block]
}
