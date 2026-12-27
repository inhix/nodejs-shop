variable "project_name" {
  description = "Prefix for resource names."
  type        = string
  default     = "nodejs-shop"
}

variable "environment" {
  description = "Whose images these are. The sites' images contain a key of their environment (ADR 0042)."
  type        = string
  default     = "staging"

  validation {
    condition     = contains(["staging", "production"], var.environment)
    error_message = "Use staging or production."
  }
}

variable "keep_images" {
  description = "How many releases of each app to keep. Going back needs one (ADR 0042)."
  type        = number
  default     = 10

  validation {
    condition     = var.keep_images >= 2
    error_message = "Keep at least the running release and the one before it."
  }
}

variable "github_repository" {
  description = "Whose workflow may release: owner@id/name@id, as GitHub names it when it signs in (gh api repos/OWNER/NAME/actions/oidc/customization/sub)."
  type        = string
  default     = "inhix@80061057/nodejs-shop@1468941740"

  # With the numbers, nobody can take over the name after a rename.
  validation {
    condition     = can(regex("^[A-Za-z0-9-]+@[0-9]+/[A-Za-z0-9_.-]+@[0-9]+$", var.github_repository))
    error_message = "Use owner@id/name@id."
  }
}
