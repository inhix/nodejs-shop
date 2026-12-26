variable "project_name" {
  description = "Used in tags."
  type        = string
  default     = "nodejs-shop"
}

variable "domain_name" {
  description = "The domain as bought, e.g. shop.example. In terraform.tfvars, not in the repository."
  type        = string

  validation {
    condition     = can(regex("^([a-z0-9]([a-z0-9-]*[a-z0-9])?\\.)+[a-z]{2,}$", var.domain_name))
    error_message = "Use a domain name in lowercase without https://, e.g. shop.example."
  }
}
