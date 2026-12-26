output "secret_arn" {
  description = "Secret with REDIS_URL, for the API and the worker."
  value       = aws_secretsmanager_secret.this.arn
}

output "replication_group_id" {
  description = "For alarms."
  value       = aws_elasticache_replication_group.this.id
}
