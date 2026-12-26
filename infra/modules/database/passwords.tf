# Two users: the owner of the tables runs the migrations, the shop's own user only reads and writes
# data. RDS creates the owner; `setup-app-user` creates the other one (docs/runbooks/database-user.md).
#
# The passwords exist only while Terraform runs (`ephemeral`) and go straight into the database and
# Secrets Manager through write-only arguments (`_wo`), so they are in neither state nor plan.
# Terraform makes new ones on every run and throws them away, unless password_version changed.

locals {
  users = {
    owner = "shop_owner"
    app   = "shop_app"
  }

  # verify-full: encrypted, and the server must prove that it is ours, with a certificate from RDS's
  # own authorities. That file is in the API's image (apps/api/certs).
  address = "${aws_db_instance.this.address}:${aws_db_instance.this.port}/${local.database}?sslmode=verify-full&sslrootcert=/app/certs/aws-rds-eu-central-1.crt"
}

ephemeral "aws_secretsmanager_random_password" "this" {
  for_each = local.users

  password_length     = 48
  exclude_punctuation = true # it becomes part of a URL
}

resource "aws_secretsmanager_secret" "this" {
  for_each = local.users

  name        = "${var.name}/database-${each.key}"
  description = "DATABASE_URL of ${each.value}"

  # A disposable environment is soon created again, and AWS keeps a deleted secret's name reserved.
  recovery_window_in_days = var.disposable ? 0 : 30
}

resource "aws_secretsmanager_secret_version" "this" {
  for_each = local.users

  secret_id = aws_secretsmanager_secret.this[each.key].id
  secret_string_wo = jsonencode({
    DATABASE_URL = "postgres://${each.value}:${ephemeral.aws_secretsmanager_random_password.this[each.key].random_password}@${local.address}"
  })
  secret_string_wo_version = var.password_version
}
