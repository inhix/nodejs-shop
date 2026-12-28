mock_provider "aws" {
  mock_data "aws_caller_identity" {
    defaults = { account_id = "123456789012" }
  }

  mock_data "aws_region" {
    defaults = { region = "eu-central-1" }
  }

  mock_data "aws_iam_openid_connect_provider" {
    defaults = { arn = "arn:aws:iam::123456789012:oidc-provider/token.actions.githubusercontent.com" }
  }
}

override_resource {
  target = aws_ecr_repository.this["api"]
  values = { arn = "arn:api" }
}

override_resource {
  target = aws_ecr_repository.this["storefront"]
  values = { arn = "arn:storefront" }
}

override_resource {
  target = aws_ecr_repository.this["admin"]
  values = { arn = "arn:admin" }
}

run "one_place_per_image" {
  command = plan

  assert {
    condition = toset([for repository in aws_ecr_repository.this : repository.name]) == toset([
      "nodejs-shop-staging/api",
      "nodejs-shop-staging/storefront",
      "nodejs-shop-staging/admin",
    ])
    error_message = "Unexpected repositories."
  }

  assert {
    condition = alltrue([
      for repository in aws_ecr_repository.this :
      repository.image_tag_mutability == "IMMUTABLE" && repository.image_scanning_configuration[0].scan_on_push
    ])
    error_message = "A tag must never change its image, and every image must be scanned."
  }
}

run "keeps_the_last_ten_releases" {
  command = plan

  assert {
    condition = alltrue([
      for policy in aws_ecr_lifecycle_policy.this :
      [for rule in jsondecode(policy.policy).rules : "${rule.selection.tagStatus} ${rule.selection.countType} ${rule.selection.countNumber}"]
      == ["tagged imageCountMoreThan 10", "untagged sinceImagePushed 1"]
    ])
    error_message = "The last ten releases stay; only uploads without a name go sooner."
  }

  assert {
    condition     = length(aws_ecr_lifecycle_policy.this) == 3
    error_message = "Every repository needs the rule, or its storage grows for good."
  }
}

run "refuses_to_keep_only_the_running_release" {
  command = plan

  variables {
    keep_images = 1
  }

  expect_failures = [var.keep_images]
}

run "only_main_of_this_repository_releases" {
  command = apply

  assert {
    condition = jsondecode(aws_iam_role.deploy.assume_role_policy).Statement == [
      {
        Effect    = "Allow"
        Principal = { Federated = "arn:aws:iam::123456789012:oidc-provider/token.actions.githubusercontent.com" }
        Action    = "sts:AssumeRoleWithWebIdentity"
        Condition = {
          StringEquals = {
            "token.actions.githubusercontent.com:aud" = "sts.amazonaws.com"
            "token.actions.githubusercontent.com:sub" = "repo:inhix@80061057/nodejs-shop@1468941740:environment:staging"
            "token.actions.githubusercontent.com:ref" = "refs/heads/main"
          }
        }
      },
    ]
    error_message = "Only main, in the environment staging, may release."
  }
}

# The whole list: a right that is added has to be added here too.
run "may_do_only_what_a_release_needs" {
  command = apply

  assert {
    condition = {
      for statement in jsondecode(aws_iam_role_policy.deploy.policy).Statement :
      statement.Sid => { may = join(" ", statement.Action), on = join(" ", statement.Resource) }
      } == {
      WhatAwsCannotLimit = { may = "ecr:GetAuthorizationToken ecs:DescribeTaskDefinition", on = "*" }
      UploadImages = {
        may = "ecr:BatchCheckLayerAvailability ecr:BatchGetImage ecr:CompleteLayerUpload ecr:DescribeImages ecr:GetDownloadUrlForLayer ecr:InitiateLayerUpload ecr:PutImage ecr:UploadLayerPart"
        on  = "arn:api arn:storefront arn:admin"
      }
      SeeWhatRuns = {
        may = "ecs:DescribeClusters ecs:DescribeServices ecs:DescribeTasks ecs:ListTagsForResource"
        on  = "arn:aws:ecs:eu-central-1:123456789012:cluster/nodejs-shop-staging arn:aws:ecs:eu-central-1:123456789012:service/nodejs-shop-staging/* arn:aws:ecs:eu-central-1:123456789012:task/nodejs-shop-staging/*"
      }
      ListTheTasks = { may = "ecs:ListTasks", on = "*" }
      PrepareTheNewVersion = {
        may = "ecs:RegisterTaskDefinition"
        on = join(" ", [
          for task in ["api", "worker", "storefront", "admin", "migration", "operator"] :
          "arn:aws:ecs:eu-central-1:123456789012:task-definition/nodejs-shop-staging-${task}:*"
        ])
      }
      StartTheMigration = {
        may = "ecs:RunTask"
        on  = "arn:aws:ecs:eu-central-1:123456789012:task-definition/nodejs-shop-staging-migration:*"
      }
      UpdateServices = {
        may = "ecs:UpdateService"
        on = join(" ", [
          for service in ["api", "worker", "storefront", "admin"] :
          "arn:aws:ecs:eu-central-1:123456789012:service/nodejs-shop-staging/${service}"
        ])
      }
      GiveTasksTheirRoles = {
        may = "iam:PassRole"
        on = join(" ", [
          for role in ["api-start", "worker-start", "storefront-start", "admin-start", "migration-start", "operator-start", "api", "worker", "operator"] :
          "arn:aws:iam::123456789012:role/nodejs-shop-staging-${role}"
        ])
      }
    }
    error_message = "Unexpected rights."
  }

  assert {
    condition = {
      for statement in jsondecode(aws_iam_role_policy.deploy.policy).Statement :
      statement.Sid => jsonencode(statement.Condition) if can(statement.Condition)
      } == {
      StartTheMigration = jsonencode({
        ArnEquals    = { "ecs:cluster" = "arn:aws:ecs:eu-central-1:123456789012:cluster/nodejs-shop-staging" }
        BoolIfExists = { "ecs:enable-execute-command" = "false" }
      })
      ListTheTasks        = jsonencode({ ArnEquals = { "ecs:cluster" = "arn:aws:ecs:eu-central-1:123456789012:cluster/nodejs-shop-staging" } })
      UpdateServices      = jsonencode({ BoolIfExists = { "ecs:enable-execute-command" = "false" } })
      GiveTasksTheirRoles = jsonencode({ StringEquals = { "iam:PassedToService" = "ecs-tasks.amazonaws.com" } })
    }
    error_message = "The migration only in staging's cluster, no terminals, and roles only for tasks."
  }
}

run "refuses_a_repository_without_its_numbers" {
  command = plan

  variables {
    github_repository = "inhix/nodejs-shop"
  }

  expect_failures = [var.github_repository]
}
