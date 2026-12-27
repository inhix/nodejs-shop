# Where the release puts the apps' images and ECS takes them from (ADR 0042). In a folder of its own:
# staging is destroyed after use, and going back to an earlier version needs its images.

provider "aws" {
  region = "eu-central-1"

  default_tags {
    tags = {
      Project   = var.project_name
      Stack     = "registry"
      ManagedBy = "terraform"
    }
  }
}

resource "aws_ecr_repository" "this" {
  for_each = toset(["api", "storefront", "admin"]) # the worker runs the API's image (ADR 0018)

  name = "${var.project_name}-${var.environment}/${each.key}"

  # A tag always means the same image, so nobody can swap one that was already checked.
  image_tag_mutability = "IMMUTABLE"

  # CI scans before a release. This finds what became known later.
  image_scanning_configuration {
    scan_on_push = true
  }
}

resource "aws_ecr_lifecycle_policy" "this" {
  for_each = aws_ecr_repository.this

  repository = each.value.name

  policy = jsonencode({
    rules = [
      {
        rulePriority = 1
        description  = "Keep the last ${var.keep_images} releases"
        selection = {
          tagStatus      = "tagged"
          tagPatternList = ["*"]
          countType      = "imageCountMoreThan"
          countNumber    = var.keep_images
        }
        action = { type = "expire" }
      },
      {
        rulePriority = 2
        description  = "Remove what is left of interrupted uploads"
        selection = {
          tagStatus   = "untagged"
          countType   = "sinceImagePushed"
          countUnit   = "days"
          countNumber = 1
        }
        action = { type = "expire" }
      },
    ]
  })
}
