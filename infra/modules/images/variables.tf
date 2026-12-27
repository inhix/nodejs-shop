variable "name" {
  description = "Prefix for resource names, e.g. nodejs-shop-staging."
  type        = string
}

variable "admin_origin" {
  description = "The admin's address, from which staff upload, e.g. https://admin.shop.example."
  type        = string

  validation {
    condition     = can(regex("^https://[a-z0-9.-]+$", var.admin_origin))
    error_message = "Use one https address without a path or wildcard."
  }
}

variable "keep_deleted_days" {
  description = "How long deleted photos can be brought back. The same as the database's backup_days."
  type        = number
  default     = 14
}

variable "disposable" {
  description = "The environment is destroyed after use: delete the bucket with the photos in it."
  type        = bool
  default     = false
}

variable "host" {
  description = "Where customers load the photos from, e.g. images.shop.example."
  type        = string

  validation {
    condition     = can(regex("^([a-z0-9]([a-z0-9-]*[a-z0-9])?\\.)+[a-z]{2,}$", var.host))
    error_message = "Use a host name in lowercase without https://, e.g. images.shop.example."
  }
}

variable "zone_id" {
  description = "The Route 53 zone that holds the host (infra/dns)."
  type        = string
}

variable "indexable" {
  description = "Whether search engines may list the photos."
  type        = bool
}
