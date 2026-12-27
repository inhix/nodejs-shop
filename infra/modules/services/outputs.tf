output "cluster_name" {
  description = "For the release and its one-off tasks."
  value       = aws_ecs_cluster.this.name
}

output "log_group_names" {
  description = "For alarms, by service."
  value       = { for service, group in aws_cloudwatch_log_group.service : service => group.name }
}

output "shop_env" {
  description = "Whether payments and receipts are real."
  value       = var.shop_env
}

output "copies" {
  description = "How many copies of each service a release starts."
  value       = { for service, needs in local.services : service => needs.copies }
}

output "operator_network" {
  description = "--network-configuration of the operator task. Like the worker, nothing can connect to it."
  value = join("", [
    "awsvpcConfiguration={subnets=[${join(",", var.subnet_ids)}],",
    "securityGroups=[${var.security_group_ids["worker"]}],assignPublicIp=DISABLED}",
  ])
}
