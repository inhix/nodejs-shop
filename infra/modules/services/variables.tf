variable "name" {
  description = "Prefix for resource names, e.g. nodejs-shop-staging."
  type        = string
}

variable "repositories" {
  description = "Image repositories of infra/registry: api, storefront, admin."
  type        = map(object({ arn = string, url = string }))

  validation {
    condition     = toset(keys(var.repositories)) == toset(["api", "storefront", "admin"])
    error_message = "Give the repositories of api, storefront and admin."
  }
}

variable "secret_arns" {
  description = "Secrets by name: database-owner, database-app, redis, and those of infra/secrets that this environment uses."
  type        = map(string)

  validation {
    condition = alltrue([
      for name in ["database-owner", "database-app", "redis", "encryption-keys", "nova-poshta", "checkbox"] :
      contains(keys(var.secret_arns), name)
    ])
    error_message = "Nothing starts without database-owner, database-app, redis, encryption-keys, nova-poshta and checkbox."
  }
}

variable "image_bucket" {
  description = "The bucket with the photos, and where staff's browsers send new ones."
  type        = object({ name = string, arn = string, upload_url = string })
}

variable "private_bucket" {
  description = "The bucket with photos customers sent, which nobody else can read (ADR 0060)."
  type        = object({ name = string, arn = string })
}

variable "images_url" {
  description = "Where customers load photos from, e.g. https://images.shop.example."
  type        = string
}

variable "urls" {
  description = "The public addresses: storefront, admin, api."
  type        = object({ storefront = string, admin = string, api = string })
}

variable "internal_api_url" {
  description = "Where the sites' servers reach the API."
  type        = string
}

variable "email_configuration_set" {
  description = "The SES configuration set of infra/dns, through which AWS reports bounced emails."
  type        = object({ name = string, arn = string })
  default     = null
}

variable "target_group_arns" {
  description = "Of modules/load-balancers: storefront, admin, api-webhooks, api-internal."
  type        = map(string)
}

variable "trusted_proxy_cidrs" {
  description = "Whose word the API takes for a customer's address (ADR 0024)."
  type        = list(string)
}

variable "subnet_ids" {
  description = "The application subnets, one per zone."
  type        = list(string)
}

variable "security_group_ids" {
  description = "Security groups by name: api, worker, storefront, admin, migration."
  type        = map(string)
}

variable "shop_env" {
  description = "staging takes test payments and test receipts only."
  type        = string

  validation {
    condition     = contains(["staging", "production"], var.shop_env)
    error_message = "Use staging or production."
  }
}

variable "copies" {
  description = "Copies of the API, the storefront and the admin. There is always one worker."
  type        = number

  validation {
    condition     = var.copies >= 1
    error_message = "At least one."
  }
}

# Only known names: a key pasted here by mistake would end up readable in the state and in ECS.
variable "api_settings" {
  description = "What the owner decides for the API and the worker, with the names of apps/api/src/config/config.ts."
  type        = map(string)

  validation {
    condition = alltrue([
      for name in [
        "NOVA_POSHTA_SENDER_REF", "NOVA_POSHTA_SENDER_CONTACT_REF", "NOVA_POSHTA_SENDER_CITY_REF",
        "NOVA_POSHTA_SENDER_ADDRESS_REF", "NOVA_POSHTA_SENDER_PHONE", "CHECKBOX_TAX_CODES",
        "CHECKBOX_COD_RECEIPTS", "EMAIL_FROM", "SUPPORT_EMAIL", "STAFF_ALERT_EMAIL",
      ] : contains(keys(var.api_settings), name)
    ])
    error_message = "The API does not start without NOVA_POSHTA_SENDER_REF, _CONTACT_REF, _CITY_REF, _ADDRESS_REF and _PHONE, CHECKBOX_TAX_CODES, CHECKBOX_COD_RECEIPTS, EMAIL_FROM, SUPPORT_EMAIL and STAFF_ALERT_EMAIL."
  }

  validation {
    condition = alltrue([
      for name in keys(var.api_settings) :
      can(regex("^(NOVA_POSHTA_SENDER_[A-Z_]+|CHECKBOX_(TAX_CODES|COD_RECEIPTS)|SHOP_NAME_UK|EMAIL_FROM(_NAME)?|SUPPORT_EMAIL|STAFF_ALERT_EMAIL|LOG_LEVEL|API_DOCS_ENABLED)$", name))
    ])
    error_message = "Unknown setting. Keys and passwords belong in infra/secrets, never here."
  }
}

variable "storefront_settings" {
  description = "STOREFRONT_INDEXABLE, the shop's name and description, and the seller's details, SELLER_*."
  type        = map(string)
  default     = {}

  validation {
    condition     = alltrue([for name in keys(var.storefront_settings) : can(regex("^(STOREFRONT_INDEXABLE|SHOP_(NAME|DESCRIPTION)_(UK|EN)|SELLER_[A-Z_]+)$", name))])
    error_message = "Only STOREFRONT_INDEXABLE, SHOP_NAME_*, SHOP_DESCRIPTION_* and SELLER_* are set here."
  }
}

variable "requests_repository" {
  description = "owner/name of the repository for the staff's requests to the developer. Needs the secret github-requests."
  type        = string
  default     = null

  validation {
    condition     = (var.requests_repository != null) == contains(keys(var.secret_arns), "github-requests")
    error_message = "Give the repository and the secret github-requests, or neither."
  }
}

variable "disposable" {
  description = "The environment is destroyed after use, and soon created again under the same names."
  type        = bool
  default     = false
}

variable "error_reports_dsn" {
  description = "Where the programs report unexpected errors: SENTRY_DSN (ADR 0046). It can only send, so it is no secret."
  type        = string
  default     = null
}

variable "log_retention_days" {
  description = "How long the services' logs are kept: long enough for a customer's complaint."
  type        = number
  default     = 30
}
