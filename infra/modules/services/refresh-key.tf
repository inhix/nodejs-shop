# With this key the worker tells the storefront what staff changed (#643). Made here, as nobody needs to
# know it, and in a secret of its own: the storefront must not get the shop's encryption keys. Like
# the database's passwords it exists only while Terraform runs, and is in neither state nor plan.

ephemeral "aws_secretsmanager_random_password" "refresh" {
  password_length     = 48
  exclude_punctuation = true
}

resource "aws_secretsmanager_secret" "refresh" {
  name        = "${var.name}/storefront-refresh"
  description = "STOREFRONT_REFRESH_SECRET"

  # A disposable environment is soon created again, and AWS keeps a deleted secret's name reserved.
  recovery_window_in_days = var.disposable ? 0 : 30
}

resource "aws_secretsmanager_secret_version" "refresh" {
  secret_id = aws_secretsmanager_secret.refresh.id
  secret_string_wo = jsonencode({
    STOREFRONT_REFRESH_SECRET = ephemeral.aws_secretsmanager_random_password.refresh.random_password
  })
  secret_string_wo_version = 1 # raise it for a new key, then make a release
}

locals {
  secrets = merge(var.secret_arns, { storefront-refresh = aws_secretsmanager_secret.refresh.arn })
}
