# Runs without AWS credentials: the mock provider stands in for AWS, and every run is a plan.
# Policies are built with jsonencode (not aws_iam_policy_document data sources) so their
# content is computed locally and can be checked here.

mock_provider "aws" {
  mock_data "aws_caller_identity" {
    defaults = {
      account_id = "123456789012"
    }
  }

  mock_resource "aws_s3_bucket" {
    defaults = {
      arn = "arn:aws:s3:::nodejs-shop-tfstate-123456789012"
    }
  }

  mock_resource "aws_ce_anomaly_monitor" {
    defaults = {
      arn = "arn:aws:ce::123456789012:anomalymonitor/00000000-0000-0000-0000-000000000000"
    }
  }

  mock_resource "aws_iam_openid_connect_provider" {
    defaults = {
      arn = "arn:aws:iam::123456789012:oidc-provider/token.actions.githubusercontent.com"
    }
  }
}

variables {
  alert_emails = ["alerts@example.com"]
}

run "state_bucket_is_private_versioned_encrypted" {
  command = apply # with a mock provider, apply only computes values; nothing reaches AWS

  assert {
    condition     = aws_s3_bucket.state.bucket == "nodejs-shop-tfstate-123456789012"
    error_message = "The state bucket name must include the account ID."
  }

  assert {
    condition     = aws_s3_bucket_versioning.state.versioning_configuration[0].status == "Enabled"
    error_message = "State versioning must be enabled."
  }

  assert {
    condition = alltrue([
      aws_s3_bucket_public_access_block.state.block_public_acls,
      aws_s3_bucket_public_access_block.state.block_public_policy,
      aws_s3_bucket_public_access_block.state.ignore_public_acls,
      aws_s3_bucket_public_access_block.state.restrict_public_buckets,
    ])
    error_message = "All public access must be blocked."
  }

  assert {
    condition     = one(one(aws_s3_bucket_server_side_encryption_configuration.state.rule).apply_server_side_encryption_by_default).sse_algorithm == "AES256"
    error_message = "State must be encrypted at rest."
  }

  assert {
    condition     = jsondecode(aws_s3_bucket_policy.state.policy).Statement[0].Condition.Bool["aws:SecureTransport"] == "false"
    error_message = "The bucket policy must deny requests without TLS."
  }

  # The condition alone proves nothing: the statement must deny, every action, on the bucket
  # and every object in it. Each could be changed with the tests and Trivy green (#120).
  assert {
    condition = (
      jsondecode(aws_s3_bucket_policy.state.policy).Statement[0].Effect == "Deny" &&
      jsondecode(aws_s3_bucket_policy.state.policy).Statement[0].Principal == "*" &&
      jsondecode(aws_s3_bucket_policy.state.policy).Statement[0].Action == "s3:*"
    )
    error_message = "The TLS statement must deny every action to everyone."
  }

  assert {
    condition = toset(jsondecode(aws_s3_bucket_policy.state.policy).Statement[0].Resource) == toset([
      "arn:aws:s3:::nodejs-shop-tfstate-123456789012",
      "arn:aws:s3:::nodejs-shop-tfstate-123456789012/*",
    ])
    error_message = "The TLS statement must cover the bucket and every object in it."
  }

  assert {
    condition     = one(aws_s3_bucket_ownership_controls.state.rule).object_ownership == "BucketOwnerEnforced"
    error_message = "ACLs must be disabled (BucketOwnerEnforced)."
  }
}

run "budget_alerts_at_50_80_100_percent_and_forecast" {
  command = apply

  assert {
    condition     = aws_budgets_budget.monthly.limit_amount == "20" && aws_budgets_budget.monthly.limit_unit == "USD"
    error_message = "The default budget is 20 USD per month."
  }

  assert {
    condition = toset([for n in aws_budgets_budget.monthly.notification : "${n.notification_type}:${n.threshold}"]) == toset([
      "ACTUAL:50", "ACTUAL:80", "ACTUAL:100", "FORECASTED:100",
    ])
    error_message = "Budget notifications must cover 50/80/100% actual and 100% forecast."
  }
}

run "creates_the_anomaly_monitor_when_none_is_given" {
  command = apply

  assert {
    condition     = length(aws_ce_anomaly_monitor.services) == 1
    error_message = "Without services_monitor_arn the stack creates the monitor."
  }

  assert {
    condition     = tolist(aws_ce_anomaly_subscription.email.monitor_arn_list) == tolist([aws_ce_anomaly_monitor.services[0].arn])
    error_message = "The subscription must use the created monitor."
  }
}

run "subscribes_to_an_existing_anomaly_monitor" {
  command = apply

  variables {
    services_monitor_arn = "arn:aws:ce::123456789012:anomalymonitor/11111111-1111-1111-1111-111111111111"
  }

  assert {
    condition     = length(aws_ce_anomaly_monitor.services) == 0
    error_message = "AWS allows one services monitor per account: with an ARN given, none is created."
  }

  assert {
    condition     = tolist(aws_ce_anomaly_subscription.email.monitor_arn_list) == tolist(["arn:aws:ce::123456789012:anomalymonitor/11111111-1111-1111-1111-111111111111"])
    error_message = "The subscription must use the given monitor."
  }
}

run "rejects_a_region_the_backend_does_not_use" {
  command = plan

  variables {
    aws_region = "eu-west-1"
  }

  expect_failures = [var.aws_region]
}

run "rejects_invalid_alert_email" {
  command = plan

  variables {
    alert_emails = ["not-an-email"]
  }

  expect_failures = [var.alert_emails]
}
