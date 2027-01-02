variable "name" {
  description = "Prefix for resource names, e.g. nodejs-shop-staging."
  type        = string
}

variable "disposable" {
  description = "The environment is destroyed after use: delete the bucket with the photos in it."
  type        = bool
  default     = false
}
