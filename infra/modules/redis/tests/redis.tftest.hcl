# Runs without AWS credentials: with a mock provider, `apply` only computes values.

mock_provider "aws" {
  # Redis takes no password shorter than 16 characters, and an invented one has 8.
  mock_ephemeral "aws_secretsmanager_random_password" {
    defaults = { random_password = "not-a-real-password" }
  }

  mock_resource "aws_elasticache_replication_group" {
    defaults = { primary_endpoint_address = "redis.test" }
  }
}

variables {
  name              = "shop-test"
  subnet_ids        = ["subnet-data-a", "subnet-data-b"]
  security_group_id = "sg-redis"
  node_type         = "cache.t4g.small"
}

run "never_throws_jobs_away" {
  command = apply

  assert {
    condition = (
      aws_elasticache_replication_group.this.parameter_group_name == aws_elasticache_parameter_group.this.name &&
      [for p in aws_elasticache_parameter_group.this.parameter : p.value if p.name == "maxmemory-policy"] == ["noeviction"]
    )
    error_message = "Redis must refuse writes when full, not delete BullMQ's keys."
  }

  assert {
    condition = (
      aws_elasticache_replication_group.this.num_cache_clusters == 2 &&
      aws_elasticache_replication_group.this.multi_az_enabled &&
      aws_elasticache_replication_group.this.automatic_failover_enabled
    )
    error_message = "A copy in the other zone must take over by itself."
  }
}

run "is_private_and_encrypted" {
  command = apply

  assert {
    condition = (
      toset(aws_elasticache_subnet_group.this.subnet_ids) == toset(["subnet-data-a", "subnet-data-b"]) &&
      aws_elasticache_replication_group.this.subnet_group_name == aws_elasticache_subnet_group.this.name &&
      toset(aws_elasticache_replication_group.this.security_group_ids) == toset(["sg-redis"])
    )
    error_message = "Redis must be reachable only inside the network."
  }

  assert {
    condition = (
      tobool(aws_elasticache_replication_group.this.at_rest_encryption_enabled) &&
      aws_elasticache_replication_group.this.transit_encryption_enabled &&
      aws_elasticache_replication_group.this.transit_encryption_mode == "required"
    )
    error_message = "Redis must be encrypted, and refuse unencrypted connections."
  }

  assert {
    condition     = local.address == "redis.test:6379"
    error_message = "The shop must write to the primary node, which stays the same name after a failover."
  }
}

run "no_password_is_stored" {
  command = apply

  # Write-only arguments read back as null; a password in a normal argument would show up here.
  assert {
    condition     = aws_elasticache_replication_group.this.auth_token == null && aws_elasticache_replication_group.this.auth_token_wo_version == 1
    error_message = "Redis must need a password, and it must be write-only."
  }

  assert {
    condition     = aws_secretsmanager_secret_version.this.secret_string == null && aws_secretsmanager_secret_version.this.secret_string_wo_version == 1
    error_message = "The connection string must be write-only."
  }
}

run "a_new_password_does_not_cut_off_the_shop" {
  command = apply

  variables {
    password_version = 2
  }

  assert {
    condition = (
      aws_elasticache_replication_group.this.auth_token_wo_version == 2 &&
      aws_secretsmanager_secret_version.this.secret_string_wo_version == 2 &&
      aws_elasticache_replication_group.this.auth_token_update_strategy == "ROTATE"
    )
    error_message = "Redis and the secret must change together, and the old password must go on working."
  }
}

run "secrets_can_be_recovered_unless_disposable" {
  command = apply

  assert {
    condition     = aws_secretsmanager_secret.this.recovery_window_in_days == 30
    error_message = "A deleted secret must be recoverable for 30 days."
  }
}

run "a_disposable_one_frees_its_names" {
  command = apply

  variables {
    disposable = true
  }

  assert {
    condition     = aws_secretsmanager_secret.this.recovery_window_in_days == 0
    error_message = "Staging must be creatable again under the same names."
  }
}
