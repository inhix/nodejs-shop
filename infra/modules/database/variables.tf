variable "name" {
  description = "Prefix for resource names, e.g. nodejs-shop-staging."
  type        = string
}

variable "subnet_ids" {
  description = "The network module's data subnets."
  type        = list(string)
}

variable "security_group_id" {
  description = "The network module's group \"postgres\"."
  type        = string
}

variable "instance_class" {
  description = "Size of the database server (ADR 0040)."
  type        = string
}

variable "standby" {
  description = "Keep a copy in a second zone that takes over when the first fails."
  type        = bool
}

variable "disposable" {
  description = "The environment is destroyed after use: allow deleting the database, with its backups and without a final one."
  type        = bool
  default     = false
}

variable "backup_days" {
  description = "How far back the database can be restored. Data of deleted customers stays in backups this long."
  type        = number
  default     = 14

  validation {
    condition     = var.backup_days >= 7 && var.backup_days <= 35
    error_message = "Keep backups for 7 to 35 days (AWS's maximum)."
  }
}

variable "password_version" {
  description = "Raise by one to generate new passwords for both users (infra/README.md: the shop is down until the services are replaced)."
  type        = number
  default     = 1
}
