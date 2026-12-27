variable "name" {
  description = "Prefix for resource names, e.g. nodejs-shop-staging."
  type        = string

  # AWS allows 32 characters for a load balancer's name; "-internal" takes 9.
  validation {
    condition     = length(var.name) <= 23
    error_message = "Use at most 23 characters."
  }
}

variable "vpc_id" {
  description = "The network module's VPC."
  type        = string
}

variable "public_subnet_ids" {
  description = "Subnets of the public load balancer."
  type        = list(string)
}

variable "application_subnet_ids" {
  description = "Subnets of the internal load balancer."
  type        = list(string)
}

variable "security_group_ids" {
  description = "The network module's security groups by name."
  type        = map(string)
}

variable "domain_name" {
  description = "The storefront's address. The admin, the API and the www redirect are under it."
  type        = string

  validation {
    condition     = can(regex("^([a-z0-9]([a-z0-9-]*[a-z0-9])?\\.)+[a-z]{2,}$", var.domain_name))
    error_message = "Use a domain name in lowercase without https://, e.g. shop.example."
  }
}

variable "zone_id" {
  description = "The Route 53 zone that holds the domain (infra/dns)."
  type        = string
}

variable "allowed_cidrs" {
  description = "Who may open the storefront and the admin. null: everybody. Webhooks are open either way."
  type        = list(string)
  default     = null

  # AWS allows five values per listener rule, and the host name is one of them.
  validation {
    condition     = var.allowed_cidrs == null || try(length(var.allowed_cidrs) >= 1 && length(var.allowed_cidrs) <= 4, false)
    error_message = "List one to four address ranges, or null for everybody."
  }
}

variable "worker_cidrs" {
  description = "Where the worker's calls come from, if allowed_cidrs closes the storefront to it. They may only refresh the storefront."
  type        = list(string)
  default     = []

  # Five values per rule: the host name, the path and these.
  validation {
    condition     = length(var.worker_cidrs) <= 3
    error_message = "List at most three address ranges."
  }
}

variable "deletion_protection" {
  description = "Refuse to delete the load balancers. Off where the environment is destroyed after use."
  type        = bool
  default     = true
}
