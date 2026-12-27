output "cluster_name" {
  description = "For the release and its one-off tasks."
  value       = aws_ecs_cluster.this.name
}

output "log_group_names" {
  description = "For alarms, by service."
  value       = { for service, group in aws_cloudwatch_log_group.service : service => group.name }
}
