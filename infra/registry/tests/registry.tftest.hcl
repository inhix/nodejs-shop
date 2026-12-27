mock_provider "aws" {}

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
