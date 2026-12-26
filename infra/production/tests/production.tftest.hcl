# What is particular to production; the modules have their own tests.

mock_provider "aws" {
  mock_data "aws_route53_zone" {
    defaults = { zone_id = "Z123" }
  }
}

variables {
  domain_name = "shop.example"
}

run "is_on_the_domain_itself" {
  command = plan

  assert {
    condition = output.urls == {
      storefront = "https://shop.example"
      admin      = "https://admin.shop.example"
      api        = "https://api.shop.example"
    }
    error_message = "The shop must be on the domain itself."
  }
}
