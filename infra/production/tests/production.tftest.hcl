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
  api_settings = {
    NOVA_POSHTA_SENDER_REF         = "x"
    NOVA_POSHTA_SENDER_CONTACT_REF = "x"
    NOVA_POSHTA_SENDER_CITY_REF    = "x"
    NOVA_POSHTA_SENDER_ADDRESS_REF = "x"
    NOVA_POSHTA_SENDER_PHONE       = "+380500000000"
    CHECKBOX_TAX_CODES             = ""
    CHECKBOX_COD_RECEIPTS          = "false"
    EMAIL_FROM                     = "no-reply@shop.example"
    SUPPORT_EMAIL                  = "support@shop.example"
    STAFF_ALERT_EMAIL              = "staff@shop.example"
  }
  storefront_settings = { STOREFRONT_INDEXABLE = "true" }
  domain_name         = "shop.example"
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

run "photos_are_on_the_domain_and_in_search_results" {
  command = plan

  assert {
    condition     = module.images.url == "https://images.shop.example" && module.images.indexable
    error_message = "The shop's photos must be on its domain, and search engines may list them."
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

run "runs_as_production" {
  command = plan

  assert {
    condition     = module.services.shop_env == "production" && module.services.copies == { api = 2, worker = 1, storefront = 2, admin = 2 }
    error_message = "Production needs real payments, and two copies of what customers and staff use."
  }
}
