mock_provider "aws" {
  mock_resource "aws_sesv2_email_identity" {
    defaults = { dkim_signing_attributes = { tokens = ["one", "two", "three"] } }
  }
}

variables {
  alert_email = "owner@shop.example"
}

run "one_zone_for_the_domain" {
  command = plan

  variables {
    domain_name = "shop.example"
  }

  assert {
    condition     = aws_route53_zone.this.name == "shop.example" && length(aws_route53_zone.this.vpc) == 0
    error_message = "The zone must be public and named like the domain."
  }
}

run "refuses_a_web_address" {
  command = plan

  variables {
    domain_name = "https://shop.example/"
  }

  expect_failures = [var.domain_name]
}
