output "secret_arns" {
  description = "Secrets with DATABASE_URL: \"owner\" for migrations only, \"app\" for the API and the worker."
  value       = { for user, secret in aws_secretsmanager_secret.this : user => secret.arn }
}

output "instance_identifier" {
  description = "For alarms."
  value       = aws_db_instance.this.identifier
}
