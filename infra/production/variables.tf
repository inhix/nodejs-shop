variable "project_name" {
  description = "Prefix for resource names."
  type        = string
  default     = "nodejs-shop"
}

variable "domain_name" {
  description = "The domain of infra/dns. The shop is on the domain itself."
  type        = string
}
