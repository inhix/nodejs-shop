output "name_servers" {
  description = "Enter these four at the registrar where the domain was bought."
  value       = aws_route53_zone.this.name_servers
}
