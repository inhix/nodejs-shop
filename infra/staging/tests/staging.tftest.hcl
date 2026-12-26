# What is particular to staging; the modules have their own tests.

mock_provider "aws" {
  mock_data "aws_route53_zone" {
    defaults = { zone_id = "Z123" }
  }
}

variables {
  domain_name   = "shop.example"
  allowed_cidrs = ["203.0.113.7/32"]
}

run "is_under_the_staging_name" {
  command = plan

  assert {
    condition = output.urls == {
      storefront = "https://staging.shop.example"
      admin      = "https://admin.staging.shop.example"
      api        = "https://api.staging.shop.example"
    }
    error_message = "Staging must never take the shop's own addresses."
  }
}

run "refuses_to_be_open_to_everybody" {
  command = plan

  variables {
    allowed_cidrs = ["0.0.0.0/0"]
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
