output "vpc_id" {
  description = "The VPC."
  value       = aws_vpc.this.id
}

output "public_subnet_ids" {
  description = "For the public load balancer."
  value       = [for zone in var.zones : aws_subnet.public[zone].id]

  # AWS refuses a public load balancer while the network has no way to the internet (#686 A4).
  depends_on = [aws_internet_gateway.this, aws_route.public_internet]
}

output "application_subnet_ids" {
  description = "For the tasks and the internal load balancer."
  value       = [for zone in var.zones : aws_subnet.application[zone].id]
}

output "data_subnet_ids" {
  description = "For Postgres and Redis."
  value       = [for zone in var.zones : aws_subnet.data[zone].id]
}

output "security_group_ids" {
  description = "Security group IDs by name, e.g. security_group_ids[\"api\"]."
  value       = { for name, group in aws_security_group.this : name => group.id }
}

output "trusted_proxy_cidrs" {
  description = "TRUST_PROXY of the API and the worker: both load balancers and the Next.js servers (ADR 0024, 0041)."
  value       = concat([for zone in var.zones : local.public_cidrs[zone]], [for zone in var.zones : local.application_cidrs[zone]])
}

output "outgoing_ips" {
  description = "The addresses providers see our calls come from."
  value       = [for ip in aws_eip.nat : ip.public_ip]
}
