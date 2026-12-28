# What the release workflow may do in AWS (ADR 0042). GitHub Actions signs in without a stored key.
# In this folder because staging is destroyed after use, and the release has to find out whether it is
# on.

data "aws_caller_identity" "current" {}
data "aws_region" "current" {}

# Made once by infra/bootstrap.
data "aws_iam_openid_connect_provider" "github" {
  url = "https://${local.github}"
}

locals {
  github = "token.actions.githubusercontent.com"
  name   = "${var.project_name}-${var.environment}"
  ecs    = "arn:aws:ecs:${data.aws_region.current.region}:${data.aws_caller_identity.current.account_id}"
  roles  = "arn:aws:iam::${data.aws_caller_identity.current.account_id}:role"

  # The names in infra/modules/services.
  services = ["api", "worker", "storefront", "admin"]
  tasks    = concat(local.services, ["migration", "operator"])
}

resource "aws_iam_role" "deploy" {
  name                 = "${local.name}-deploy"
  description          = "Releases to ${var.environment} from GitHub Actions"
  max_session_duration = 3600

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect    = "Allow"
        Principal = { Federated = data.aws_iam_openid_connect_provider.github.arn }
        Action    = "sts:AssumeRoleWithWebIdentity"
        Condition = {
          StringEquals = {
            "${local.github}:aud" = "sts.amazonaws.com"
            "${local.github}:sub" = "repo:${var.github_repository}:environment:${var.environment}"
            # GitHub's environment should allow main only. This holds even if someone changes that.
            "${local.github}:ref" = "refs/heads/main"
          }
        }
      },
    ]
  })
}

resource "aws_iam_role_policy" "deploy" {
  name = "release"
  role = aws_iam_role.deploy.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid    = "WhatAwsCannotLimit"
        Effect = "Allow"
        # Signing in to the registry, and reading task definitions: they name secrets but hold none.
        Action   = ["ecr:GetAuthorizationToken", "ecs:DescribeTaskDefinition"]
        Resource = ["*"]
      },
      {
        Sid    = "UploadImages"
        Effect = "Allow"
        Action = [
          "ecr:BatchCheckLayerAvailability",
          "ecr:BatchGetImage",
          "ecr:CompleteLayerUpload",
          "ecr:DescribeImages",
          "ecr:GetDownloadUrlForLayer",
          "ecr:InitiateLayerUpload",
          "ecr:PutImage",
          "ecr:UploadLayerPart",
        ]
        Resource = [for app in ["api", "storefront", "admin"] : aws_ecr_repository.this[app].arn]
      },
      {
        Sid      = "SeeWhatRuns"
        Effect   = "Allow"
        Action   = ["ecs:DescribeClusters", "ecs:DescribeServices", "ecs:DescribeTasks", "ecs:ListTagsForResource"]
        Resource = ["${local.ecs}:cluster/${local.name}", "${local.ecs}:service/${local.name}/*", "${local.ecs}:task/${local.name}/*"]
      },
      {
        # To see whether the old worker is gone. AWS has no resource to limit this by, only the cluster.
        Sid       = "ListTheTasks"
        Effect    = "Allow"
        Action    = ["ecs:ListTasks"]
        Resource  = ["*"]
        Condition = { ArnEquals = { "ecs:cluster" = "${local.ecs}:cluster/${local.name}" } }
      },
      {
        Sid      = "PrepareTheNewVersion"
        Effect   = "Allow"
        Action   = ["ecs:RegisterTaskDefinition"]
        Resource = [for task in local.tasks : "${local.ecs}:task-definition/${local.name}-${task}:*"]
      },
      {
        Sid       = "StartTheMigration"
        Effect    = "Allow"
        Action    = ["ecs:RunTask"]
        Resource  = ["${local.ecs}:task-definition/${local.name}-migration:*"]
        Condition = merge(local.no_terminal, { ArnEquals = { "ecs:cluster" = "${local.ecs}:cluster/${local.name}" } })
      },
      {
        Sid       = "UpdateServices"
        Effect    = "Allow"
        Action    = ["ecs:UpdateService"]
        Resource  = [for service in local.services : "${local.ecs}:service/${local.name}/${service}"]
        Condition = local.no_terminal
      },
      {
        # A task gets its roles from whoever starts it, so only these can be handed on.
        Sid    = "GiveTasksTheirRoles"
        Effect = "Allow"
        Action = ["iam:PassRole"]
        Resource = concat(
          [for task in local.tasks : "${local.roles}/${local.name}-${task}-start"],
          [for task in ["api", "worker", "operator"] : "${local.roles}/${local.name}-${task}"],
        )
        Condition = { StringEquals = { "iam:PassedToService" = "ecs-tasks.amazonaws.com" } }
      },
    ]
  })
}

locals {
  # A release never needs a terminal in what it starts.
  no_terminal = { BoolIfExists = { "ecs:enable-execute-command" = "false" } }
}
