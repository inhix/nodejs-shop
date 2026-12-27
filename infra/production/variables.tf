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

variable "api_settings" {
  description = "Settings of the API and the worker that only the owner knows, with their names (infra/README.md)."
  type        = map(string)
}

variable "storefront_settings" {
  description = "STOREFRONT_INDEXABLE, the shop's name and description, and the seller's details for the legal pages, SELLER_*."
  type        = map(string)
}

variable "requests_repository" {
  description = "owner/name of the repository for the staff's requests. Together with the secret github-requests."
  type        = string
  default     = null
}
