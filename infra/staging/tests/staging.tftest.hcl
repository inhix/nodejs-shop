# What is particular to staging; the modules have their own tests.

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
  api_settings = {
    NOVA_POSHTA_SENDER_REF         = "x"
    NOVA_POSHTA_SENDER_CONTACT_REF = "x"
    NOVA_POSHTA_SENDER_CITY_REF    = "x"
    NOVA_POSHTA_SENDER_ADDRESS_REF = "x"
    NOVA_POSHTA_SENDER_PHONE       = "+380500000000"
    CHECKBOX_TAX_CODES             = ""
    CHECKBOX_COD_RECEIPTS          = "false"
    EMAIL_FROM                     = "no-reply@staging.shop.example"
    SUPPORT_EMAIL                  = "support@shop.example"
    STAFF_ALERT_EMAIL              = "staff@shop.example"
  }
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

run "photos_are_under_the_staging_name_and_not_in_search_results" {
  command = plan

  assert {
    condition     = module.images.url == "https://images.staging.shop.example" && !module.images.indexable
    error_message = "Staging's photos must have staging's address, and stay out of search results."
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

run "runs_as_staging" {
  command = plan

  assert {
    condition     = module.services.shop_env == "staging" && module.services.copies == { api = 1, worker = 1, storefront = 1, admin = 1 }
    error_message = "Staging must take test payments only, with one copy of each program."
  }
}

run "the_worker_can_refresh_the_storefront" {
  command = plan

  assert {
    condition     = module.load_balancers.worker_can_refresh
    error_message = "Staging lets only listed visitors in, so staff's changes would show after five minutes."
  }
}

run "refuses_a_sender_that_may_not_send" {
  command = plan

  variables {
    api_settings = { EMAIL_FROM = "no-reply@shop.example" }
  }

  expect_failures = [var.api_settings]
}
