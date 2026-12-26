# Postgres on RDS (ADR 0004, 0040): in the data subnets, without a way to the internet.

locals {
  database = "shop"
}

resource "aws_db_subnet_group" "this" {
  name       = var.name
  subnet_ids = var.subnet_ids
}

resource "aws_db_parameter_group" "this" {
  name   = "${var.name}-postgres18"
  family = "postgres18"

  # RDS's default since Postgres 15. Written down so that it does not depend on a default.
  parameter {
    name  = "rds.force_ssl"
    value = "1"
  }

  lifecycle {
    create_before_destroy = true
  }
}

# Two exceptions, accepted by the repository owner on 2026-12-26 (#602):
# - AWS-0176, no logins through IAM: only our services get the generated passwords, and nothing
#   outside the network reaches the database.
# - AWS-0177, no deletion protection: only where `disposable` is set. Tests check that it is on by
#   default and in production.
#trivy:ignore:AWS-0176:exp:2027-06-26
#trivy:ignore:AWS-0177:exp:2027-06-26
resource "aws_db_instance" "this" {
  identifier = var.name

  engine                      = "postgres"
  engine_version              = "18" # the same major version as docker-compose.yml
  allow_major_version_upgrade = false
  instance_class              = var.instance_class
  multi_az                    = var.standby
  parameter_group_name        = aws_db_parameter_group.this.name

  storage_type          = "gp3"
  allocated_storage     = 20
  max_allocated_storage = 100 # grows by itself, up to this many GB
  storage_encrypted     = true

  db_subnet_group_name   = aws_db_subnet_group.this.name
  vpc_security_group_ids = [var.security_group_id]
  publicly_accessible    = false

  # Write-only: Terraform sends the password and does not store it.
  db_name             = local.database
  username            = local.users.owner
  password_wo         = ephemeral.aws_secretsmanager_random_password.this["owner"].random_password
  password_wo_version = var.password_version

  # UTC. Small updates on Tuesday, about 4:00 in Kyiv; the backup before them.
  auto_minor_version_upgrade = true
  maintenance_window         = "tue:01:30-tue:02:30"
  backup_window              = "00:00-00:30"
  backup_retention_period    = var.backup_days
  copy_tags_to_snapshot      = true

  deletion_protection       = !var.disposable
  delete_automated_backups  = var.disposable
  skip_final_snapshot       = var.disposable
  final_snapshot_identifier = var.disposable ? null : "${var.name}-final"
}
