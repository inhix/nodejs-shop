mock_provider "aws" {}

run "one_place_per_provider" {
  command = plan

  assert {
    condition = toset([for secret in aws_secretsmanager_secret.this : secret.name]) == toset([
      "nodejs-shop-staging/encryption-keys",
      "nodejs-shop-staging/monobank",
      "nodejs-shop-staging/liqpay",
      "nodejs-shop-staging/nova-poshta",
      "nodejs-shop-staging/checkbox",
      "nodejs-shop-staging/anthropic",
      "nodejs-shop-staging/github-requests",
    ])
    error_message = "Unexpected secrets."
  }

  assert {
    condition     = alltrue([for secret in aws_secretsmanager_secret.this : secret.recovery_window_in_days == 30])
    error_message = "A deleted secret must be recoverable for 30 days."
  }
}

run "refuses_an_unknown_environment" {
  command = plan

  variables {
    environment = "prod"
  }

  expect_failures = [var.environment]
}
