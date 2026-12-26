variable "project_name" {
  description = "Prefix for resource names."
  type        = string
  default     = "nodejs-shop"
}

variable "environment" {
  description = "Whose keys these are. staging here; production in the owner's private copy (ADR 0040)."
  type        = string
  default     = "staging"

  validation {
    condition     = contains(["staging", "production"], var.environment)
    error_message = "Use staging or production."
  }
}
