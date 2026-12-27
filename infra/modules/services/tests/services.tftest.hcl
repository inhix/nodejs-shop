# Runs without AWS credentials: with a mock provider, `apply` only computes values.

mock_provider "aws" {
  mock_data "aws_caller_identity" {
    defaults = { account_id = "123456789012" }
  }

  mock_data "aws_region" {
    defaults = { region = "eu-central-1" }
  }

  mock_resource "aws_cloudwatch_log_group" {
    defaults = { arn = "arn:logs" }
  }
}

variables {
  name             = "shop-test"
  image_bucket_arn = "arn:photos"
  repository_arns  = { api = "arn:repo-api", storefront = "arn:repo-storefront", admin = "arn:repo-admin" }
  secret_arns = {
    database-owner  = "arn:database-owner"
    database-app    = "arn:database-app"
    redis           = "arn:redis"
    encryption-keys = "arn:encryption-keys"
    monobank        = "arn:monobank"
    nova-poshta     = "arn:nova-poshta"
    checkbox        = "arn:checkbox"
    anthropic       = "arn:anthropic"
  }
}

run "each_service_reads_only_its_own_secrets" {
  command = apply

  assert {
    condition = {
      for service, policy in aws_iam_role_policy.start : service => flatten([
        for statement in jsondecode(policy.policy).Statement : statement.Resource
        if contains(statement.Action, "secretsmanager:GetSecretValue")
      ])
      } == {
      # LiqPay and GitHub are not used here, so nobody may ask for them.
      api        = ["arn:database-app", "arn:redis", "arn:encryption-keys", "arn:monobank", "arn:nova-poshta", "arn:checkbox", "arn:anthropic"]
      worker     = ["arn:database-app", "arn:redis", "arn:encryption-keys", "arn:monobank", "arn:nova-poshta", "arn:checkbox"]
      storefront = []
      admin      = []
    }
    error_message = "Unexpected access to secrets."
  }
}

run "each_service_fetches_only_its_own_image" {
  command = apply

  assert {
    condition = {
      for service, policy in aws_iam_role_policy.start : service => flatten([
        for statement in jsondecode(policy.policy).Statement : statement.Resource
        if contains(statement.Action, "ecr:BatchGetImage")
      ])
      } == {
      api        = ["arn:repo-api"]
      worker     = ["arn:repo-api"]
      storefront = ["arn:repo-storefront"]
      admin      = ["arn:repo-admin"]
    }
    error_message = "Unexpected access to images."
  }

  assert {
    condition = alltrue(flatten([
      for policy in aws_iam_role_policy.start : [
        for statement in jsondecode(policy.policy).Statement :
        statement.Action == ["ecr:GetAuthorizationToken"] || !contains(statement.Resource, "*")
      ]
    ]))
    error_message = "Only the registry's sign-in may be for everything."
  }
}

run "only_the_api_and_the_worker_reach_the_photos" {
  command = apply

  assert {
    condition = {
      for service, policy in aws_iam_role_policy.images : service => {
        for statement in jsondecode(policy.policy).Statement :
        one(statement.Resource) => join(" ", statement.Action)
      }
      } == {
      api    = { "arn:photos" = "s3:ListBucket", "arn:photos/*" = "s3:GetObject s3:PutObject s3:DeleteObject" }
      worker = { "arn:photos" = "s3:ListBucket", "arn:photos/*" = "s3:DeleteObject" }
    }
    error_message = "Unexpected rights to the photos."
  }

  assert {
    condition     = toset(keys(aws_iam_role.program)) == toset(["api", "worker"])
    error_message = "The storefront and the admin need no rights in AWS."
  }
}

run "roles_are_for_tasks_of_this_account" {
  command = apply

  assert {
    condition = alltrue([
      for role in concat(values(aws_iam_role.start), values(aws_iam_role.program)) :
      one(jsondecode(role.assume_role_policy).Statement).Principal == { Service = "ecs-tasks.amazonaws.com" } &&
      one(jsondecode(role.assume_role_policy).Statement).Condition == {
        StringEquals = { "aws:SourceAccount" = "123456789012" }
        ArnLike      = { "aws:SourceArn" = "arn:aws:ecs:eu-central-1:123456789012:*" }
      }
    ])
    error_message = "Only ECS tasks of this account may use the roles."
  }
}

run "keeps_logs_for_thirty_days" {
  command = apply

  assert {
    condition = { for service, group in aws_cloudwatch_log_group.service : group.name => group.retention_in_days } == {
      "/shop-test/api"        = 30
      "/shop-test/worker"     = 30
      "/shop-test/storefront" = 30
      "/shop-test/admin"      = 30
    }
    error_message = "Every service needs its own log, kept for 30 days."
  }
}

run "refuses_to_start_without_a_needed_secret" {
  command = plan

  variables {
    secret_arns = { database-app = "arn:database-app", redis = "arn:redis" }
  }

  expect_failures = [var.secret_arns]
}
