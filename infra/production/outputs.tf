output "urls" {
  description = "The public addresses."
  value       = module.load_balancers.urls
}

output "operator_network" {
  description = "For opening a terminal (docs/runbooks/staging.md)."
  value       = module.services.operator_network
}
