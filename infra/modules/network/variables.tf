variable "name" {
  description = "Prefix for resource names, e.g. nodejs-shop-staging."
  type        = string
}

variable "cidr_block" {
  description = "Address range of the VPC, a /16. Each environment has its own, so they could be connected later."
  type        = string

  validation {
    condition     = can(cidrhost(var.cidr_block, 0)) && endswith(var.cidr_block, "/16")
    error_message = "Use a /16 range, e.g. 10.10.0.0/16: the subnets are cut from it."
  }
}

variable "zones" {
  description = "Availability zones. Adding one at the end keeps the others' addresses; reordering replaces subnets."
  type        = list(string)
  default     = ["eu-central-1a", "eu-central-1b"]

  validation {
    condition     = length(distinct(var.zones)) == length(var.zones) && length(var.zones) >= 2 && length(var.zones) <= 3
    error_message = "Use two or three different zones (a load balancer needs two)."
  }
}

variable "nat_gateway_per_zone" {
  description = "One NAT gateway per zone instead of one for all: no shared point of failure, for more money (ADR 0041)."
  type        = bool
  default     = false
}

variable "flow_log_retention_days" {
  description = "How long records of refused connections are kept."
  type        = number
  default     = 14
}
