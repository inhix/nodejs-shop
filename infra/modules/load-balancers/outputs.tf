output "target_group_arns" {
  description = "Where the services register their tasks: storefront, admin, api-webhooks, api-internal."
  value       = { for name, group in aws_lb_target_group.this : name => group.arn }
}

output "urls" {
  description = "The public addresses: STOREFRONT_URL, the admin, and PUBLIC_API_URL for webhooks."
  value = {
    storefront = "https://${local.hosts.storefront}"
    admin      = "https://${local.hosts.admin}"
    api        = "https://${local.hosts.api}"
  }
}

output "internal_api_url" {
  description = "API_URL of the Next.js apps."
  value       = "http://${aws_lb.internal.dns_name}"
}

output "public_load_balancer_arn" {
  description = "For the web application firewall and alarms."
  value       = aws_lb.public.arn
}
