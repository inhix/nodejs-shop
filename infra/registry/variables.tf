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
