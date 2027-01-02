# Two kinds of roles. The start role is used by ECS, before the program runs: it fetches the image and
# the secrets. The program itself never has it. The program's own role is what someone who breaks into
# it would hold, so the storefront, the admin and the migration have none.

data "aws_caller_identity" "current" {}
data "aws_region" "current" {}

locals {
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect    = "Allow"
        Principal = { Service = "ecs-tasks.amazonaws.com" }
        Action    = "sts:AssumeRole"
        # Only for tasks of this account (the "confused deputy" problem). AWS cannot limit it to one
        # cluster.
        Condition = {
          StringEquals = { "aws:SourceAccount" = data.aws_caller_identity.current.account_id }
          ArnLike = {
            "aws:SourceArn" = "arn:aws:ecs:${data.aws_region.current.region}:${data.aws_caller_identity.current.account_id}:*"
          }
        }
      },
    ]
  })

  # Without ListBucket, S3 answers "forbidden" instead of "not found" for a missing photo. Nobody may
  # delete old versions: a deleted photo can be brought back even if the API was broken into.
  image_actions = {
    api      = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"]
    worker   = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"] # smaller sizes, the sweep of unused photos
    operator = ["s3:GetObject", "s3:PutObject"]                    # clean-photos
  }
}

resource "aws_iam_role" "start" {
  for_each = local.tasks

  name               = "${var.name}-${each.key}-start"
  description        = "ECS fetches the image and the secrets of ${each.key} with it"
  assume_role_policy = local.assume_role_policy
}

resource "aws_iam_role_policy" "start" {
  for_each = local.tasks

  name = "start"
  role = aws_iam_role.start[each.key].id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = concat(
      [
        {
          Sid      = "SignInToTheRegistry"
          Effect   = "Allow"
          Action   = ["ecr:GetAuthorizationToken"]
          Resource = ["*"] # AWS offers no narrower choice
        },
        {
          Sid    = "FetchTheImage"
          Effect = "Allow"
          Action = [
            "ecr:BatchCheckLayerAvailability",
            "ecr:BatchGetImage",
            "ecr:GetDownloadUrlForLayer",
          ]
          Resource = [var.repositories[each.value.image].arn]
        },
        {
          Sid      = "WriteLogs"
          Effect   = "Allow"
          Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
          Resource = ["${aws_cloudwatch_log_group.service[each.key].arn}:log-stream:*"]
        },
      ],
      [
        for arns in [local.secret_arns[each.key]] : {
          Sid      = "ReadSecrets"
          Effect   = "Allow"
          Action   = ["secretsmanager:GetSecretValue"]
          Resource = arns
        } if length(arns) > 0
      ],
    )
  })
}

resource "aws_iam_role" "program" {
  for_each = local.image_actions

  name               = "${var.name}-${each.key}"
  description        = "What the program ${each.key} may do in AWS"
  assume_role_policy = local.assume_role_policy
}

resource "aws_iam_role_policy" "images" {
  for_each = local.image_actions

  name = "images"
  role = aws_iam_role.program[each.key].id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect   = "Allow"
        Action   = ["s3:ListBucket"]
        Resource = [var.image_bucket.arn, var.private_bucket.arn]
      },
      {
        Effect   = "Allow"
        Action   = each.value
        Resource = ["${var.image_bucket.arn}/*", "${var.private_bucket.arn}/*"]
      },
    ]
  })
}

# Only the worker sends emails, and only from the shop's address. The condition is the limit, not the
# resource: in a new account SES can refuse because of the recipient's identity, which its documentation
# does not mention (docs/vendor/aws/ses.md).
resource "aws_iam_role_policy" "email" {
  name = "email"
  role = aws_iam_role.program["worker"].id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect = "Allow"
        Action = ["ses:SendEmail"]
        Resource = concat(
          ["arn:aws:ses:${data.aws_region.current.region}:${data.aws_caller_identity.current.account_id}:identity/*"],
          var.email_configuration_set == null ? [] : [var.email_configuration_set.arn],
        )
        Condition = { StringEquals = { "ses:FromAddress" = var.api_settings["EMAIL_FROM"] } }
      },
    ]
  })
}

# Lets the owner open a terminal in this task. No service has it.
resource "aws_iam_role_policy" "terminal" {
  name = "terminal"
  role = aws_iam_role.program["operator"].id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect = "Allow"
        Action = [
          "ssmmessages:CreateControlChannel",
          "ssmmessages:CreateDataChannel",
          "ssmmessages:OpenControlChannel",
          "ssmmessages:OpenDataChannel",
        ]
        Resource = ["*"] # AWS offers no narrower choice
      },
    ]
  })
}
