variable "name" {
  description = "Prefix for resource names, e.g. nodejs-shop-staging."
  type        = string
}

variable "subnet_ids" {
  description = "The network module's data subnets."
  type        = list(string)
}

variable "security_group_id" {
  description = "The network module's group \"redis\"."
  type        = string
}

variable "node_type" {
  description = "Size of each of the two nodes (ADR 0040)."
  type        = string
}

variable "disposable" {
  description = "The environment is destroyed after use, and soon created again under the same names."
  type        = bool
  default     = false
}

variable "password_version" {
  description = "Raise by one to generate a new password (infra/README.md)."
  type        = number
  default     = 1
}
