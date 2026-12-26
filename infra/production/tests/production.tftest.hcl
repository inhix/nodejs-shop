# What is particular to production; the modules have their own tests.

mock_provider "aws" {
  # Redis takes no password shorter than 16 characters, and an invented one has 8.
  mock_ephemeral "aws_secretsmanager_random_password" {
    defaults = { random_password = "not-a-real-password" }
  }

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

run "the_data_cannot_be_deleted" {
  command = plan

  assert {
    condition     = module.database.deletion_protection
    error_message = "Production's database must never be disposable."
  }

  assert {
    condition     = !module.images.disposable
    error_message = "Production's photos must never be disposable."
  }
}
