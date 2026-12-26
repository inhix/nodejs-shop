# Redis on ElastiCache (ADR 0006, 0040): BullMQ's queues and the rate limits. Events are safe in
# Postgres until they are queued (ADR 0018); jobs already queued live only here.

resource "aws_elasticache_subnet_group" "this" {
  name       = var.name
  subnet_ids = var.subnet_ids
}

resource "aws_elasticache_parameter_group" "this" {
  name   = "${var.name}-redis7"
  family = "redis7"

  # ElastiCache's default, volatile-lru, deletes keys when memory is full, and BullMQ's could be
  # among them. A full Redis must refuse writes instead (#184); docker-compose.yml does the same.
  parameter {
    name  = "maxmemory-policy"
    value = "noeviction"
  }

  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_elasticache_replication_group" "this" {
  replication_group_id = var.name
  description          = "Queues and rate limits of ${var.name}"

  engine               = "redis"
  engine_version       = "7.1"
  node_type            = var.node_type
  parameter_group_name = aws_elasticache_parameter_group.this.name

  # A second copy in the other zone, which takes over by itself.
  num_cache_clusters         = 2
  multi_az_enabled           = true
  automatic_failover_enabled = true

  subnet_group_name  = aws_elasticache_subnet_group.this.name
  security_group_ids = [var.security_group_id]

  at_rest_encryption_enabled = true
  transit_encryption_enabled = true
  transit_encryption_mode    = "required"

  # Write-only, as the database's (modules/database/passwords.tf). ROTATE: after a change the old
  # password works too, until the next change, so the running services are not cut off.
  auth_token_wo              = ephemeral.aws_secretsmanager_random_password.this.random_password
  auth_token_wo_version      = var.password_version
  auth_token_update_strategy = "ROTATE"

  # UTC. Tuesday night, about 5:00 in Kyiv: an hour after the database.
  auto_minor_version_upgrade = true
  maintenance_window         = "tue:02:30-tue:03:30"

  # For the jobs that come from no event in Postgres, such as a retry that is waiting.
  snapshot_retention_limit = 1
  snapshot_window          = "00:30-01:30"
}

ephemeral "aws_secretsmanager_random_password" "this" {
  password_length     = 48
  exclude_punctuation = true # it becomes part of a URL
}

locals {
  # rediss: encrypted, and the server must prove that it is ours.
  address = "${aws_elasticache_replication_group.this.primary_endpoint_address}:6379"
}

resource "aws_secretsmanager_secret" "this" {
  name                    = "${var.name}/redis"
  description             = "REDIS_URL"
  recovery_window_in_days = var.disposable ? 0 : 30
}

resource "aws_secretsmanager_secret_version" "this" {
  secret_id = aws_secretsmanager_secret.this.id
  secret_string_wo = jsonencode({
    REDIS_URL = "rediss://:${ephemeral.aws_secretsmanager_random_password.this.random_password}@${local.address}"
  })
  secret_string_wo_version = var.password_version
}
