# Runs without AWS credentials: with a mock provider, `apply` only computes values.

mock_provider "aws" {
  mock_resource "aws_db_instance" {
    defaults = {
      address = "db.test"
      port    = 5432
    }
  }
}

variables {
  name              = "shop-test"
  subnet_ids        = ["subnet-data-a", "subnet-data-b"]
  security_group_id = "sg-postgres"
  instance_class    = "db.t4g.small"
  standby           = true
}

run "is_private_and_encrypted" {
  command = apply

  assert {
    condition = (
      !aws_db_instance.this.publicly_accessible &&
      toset(aws_db_subnet_group.this.subnet_ids) == toset(["subnet-data-a", "subnet-data-b"]) &&
      aws_db_instance.this.db_subnet_group_name == aws_db_subnet_group.this.name &&
      toset(aws_db_instance.this.vpc_security_group_ids) == toset(["sg-postgres"])
    )
    error_message = "The database must be reachable only inside the network."
  }

  assert {
    condition     = aws_db_instance.this.storage_encrypted
    error_message = "The database must be encrypted at rest."
  }

  assert {
    condition = (
      aws_db_instance.this.parameter_group_name == aws_db_parameter_group.this.name &&
      [for p in aws_db_parameter_group.this.parameter : p.value if p.name == "rds.force_ssl"] == ["1"]
    )
    error_message = "The database must refuse unencrypted connections."
  }

  assert {
    condition     = local.address == "db.test:5432/shop?sslmode=verify-full&sslrootcert=/app/certs/aws-rds-eu-central-1.crt"
    error_message = "The shop must check that it talks to the real database."
  }
}

run "no_password_is_stored" {
  command = apply

  # Write-only arguments read back as null; a password in a normal argument would show up here.
  assert {
    condition     = aws_db_instance.this.password == null && aws_db_instance.this.password_wo_version == 1
    error_message = "The owner's password must be write-only."
  }

  assert {
    condition     = alltrue([for v in aws_secretsmanager_secret_version.this : v.secret_string == null && v.secret_string_wo_version == 1])
    error_message = "The connection strings must be write-only."
  }

  assert {
    condition     = { for user, secret in aws_secretsmanager_secret.this : user => secret.name } == { owner = "shop-test/database-owner", app = "shop-test/database-app" }
    error_message = "The owner and the shop's user must have separate secrets."
  }

  assert {
    condition     = aws_db_instance.this.username == "shop_owner"
    error_message = "RDS creates the owner; the shop's own user has fewer rights."
  }
}

run "new_passwords_reach_the_database_and_the_secrets_together" {
  command = apply

  variables {
    password_version = 2
  }

  assert {
    condition     = aws_db_instance.this.password_wo_version == 2 && alltrue([for v in aws_secretsmanager_secret_version.this : v.secret_string_wo_version == 2])
    error_message = "The database and the secrets must change in the same run, or the shop cannot connect."
  }
}

run "is_hard_to_lose" {
  command = apply

  assert {
    condition     = aws_db_instance.this.backup_retention_period == 14 && !aws_db_instance.this.delete_automated_backups
    error_message = "Backups must be kept 14 days, even if the database is deleted."
  }

  assert {
    condition     = aws_db_instance.this.deletion_protection && !aws_db_instance.this.skip_final_snapshot && aws_db_instance.this.final_snapshot_identifier == "shop-test-final"
    error_message = "The database must be protected, and leave a final backup."
  }

  assert {
    condition     = aws_db_instance.this.multi_az
    error_message = "The standby must be on when asked for."
  }

  assert {
    condition     = alltrue([for secret in aws_secretsmanager_secret.this : secret.recovery_window_in_days == 30])
    error_message = "A deleted secret must be recoverable for 30 days."
  }

  assert {
    condition     = aws_db_instance.this.auto_minor_version_upgrade && !aws_db_instance.this.allow_major_version_upgrade && aws_db_instance.this.engine_version == "18"
    error_message = "Small updates come by themselves, a new major version never does."
  }
}

run "a_disposable_one_leaves_nothing_behind" {
  command = apply

  variables {
    disposable = true
    standby    = false
  }

  assert {
    condition = (
      !aws_db_instance.this.deletion_protection &&
      aws_db_instance.this.skip_final_snapshot &&
      aws_db_instance.this.delete_automated_backups &&
      alltrue([for secret in aws_secretsmanager_secret.this : secret.recovery_window_in_days == 0])
    )
    error_message = "Staging must be deletable, and creatable again under the same names."
  }
}

run "refuses_too_few_backups" {
  command = plan

  variables {
    backup_days = 0
  }

  expect_failures = [var.backup_days]
}
