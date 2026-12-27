variable "project_name" {
  description = "Prefix for resource names."
  type        = string
  default     = "nodejs-shop"
}

variable "domain_name" {
  description = "The domain of infra/dns. Staging is under staging.<domain>."
  type        = string
}

# No default: staging must not become public by forgetting this. In terraform.tfvars, which is not
# committed, because the list says where its users are.
variable "allowed_cidrs" {
  description = "Who may open staging, one to four IPv4 ranges, e.g. 203.0.113.7/32 for a single address."
  type        = list(string)
  nullable    = false

  validation {
    condition     = length(var.allowed_cidrs) >= 1 && alltrue([for cidr in var.allowed_cidrs : can(cidrhost(cidr, 0)) && try(tonumber(split("/", cidr)[1]) >= 16, false)])
    error_message = "List at least one IPv4 range, none wider than /16."
  }
}

variable "provider_secrets" {
  description = "Secrets of infra/secrets in use here. Add anthropic (the staff's helper) and github-requests once they have a value: a service does not start with an empty one."
  type        = list(string)
  default     = ["encryption-keys", "monobank", "liqpay", "nova-poshta", "checkbox"]
}

variable "api_settings" {
  description = "Settings of the API and the worker that only the owner knows, with their names (infra/README.md)."
  type        = map(string)

  validation {
    condition     = endswith(lookup(var.api_settings, "EMAIL_FROM", ""), "@staging.${var.domain_name}")
    error_message = "EMAIL_FROM must end with @staging.<domain_name>: only that name may send (infra/dns/email.tf)."
  }
}

variable "error_reports_dsn" {
  description = "The DSN of the Sentry project for staging's errors (docs/runbooks/errors.md)."
  type        = string
  default     = null
}

variable "requests_repository" {
  description = "owner/name of the repository for the staff's requests. Together with the secret github-requests."
  type        = string
  default     = null
}
