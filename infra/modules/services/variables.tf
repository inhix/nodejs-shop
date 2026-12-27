variable "name" {
  description = "Prefix for resource names, e.g. nodejs-shop-staging."
  type        = string
}

variable "repository_arns" {
  description = "Image repositories of infra/registry: api, storefront, admin."
  type        = map(string)

  validation {
    condition     = toset(keys(var.repository_arns)) == toset(["api", "storefront", "admin"])
    error_message = "Give the repositories of api, storefront and admin."
  }
}

variable "secret_arns" {
  description = "Secrets by name: database-owner, database-app, redis, and those of infra/secrets that this environment uses."
  type        = map(string)

  validation {
    condition = alltrue([
      for name in ["database-app", "redis", "encryption-keys", "nova-poshta", "checkbox"] :
      contains(keys(var.secret_arns), name)
    ])
    error_message = "The API does not start without database-app, redis, encryption-keys, nova-poshta and checkbox."
  }
}

variable "image_bucket_arn" {
  description = "The bucket with the photos."
  type        = string
}

variable "log_retention_days" {
  description = "How long the services' logs are kept: long enough for a customer's complaint."
  type        = number
  default     = 30
}
