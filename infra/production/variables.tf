variable "project_name" {
  description = "Prefix for resource names."
  type        = string
  default     = "nodejs-shop"
}

variable "domain_name" {
  description = "The domain of infra/dns. The shop is on the domain itself."
  type        = string
}

variable "provider_secrets" {
  description = "Secrets of infra/secrets in use here. Add anthropic (the staff's helper) and github-requests once they have a value: a service does not start with an empty one."
  type        = list(string)
  default     = ["encryption-keys", "monobank", "liqpay", "nova-poshta", "checkbox"]
}
