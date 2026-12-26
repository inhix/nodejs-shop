# Places for the keys that only the owner has: providers' keys and the shop's encryption keys.
# Terraform creates them empty; the owner enters the values in the AWS console (infra/README.md).
# In a folder of its own: staging is destroyed after use, and its sandbox keys should not have to
# be entered again each time. The database's passwords are made by modules/database.

provider "aws" {
  region = "eu-central-1"

  default_tags {
    tags = {
      Project   = var.project_name
      Stack     = "secrets"
      ManagedBy = "terraform"
    }
  }
}

locals {
  # One secret per provider, so that a service gets only the keys it needs. The values are JSON
  # with these names, the same as in .env.example.
  secrets = {
    encryption-keys = ["ORDER_TOKEN_KEY", "SECOND_FACTOR_KEY"]
    monobank        = ["MONOBANK_TOKEN"]
    liqpay          = ["LIQPAY_PUBLIC_KEY", "LIQPAY_PRIVATE_KEY"]
    nova-poshta     = ["NOVA_POSHTA_API_KEY"]
    checkbox        = ["CHECKBOX_LICENSE_KEY", "CHECKBOX_CASHIER_PIN"]
    anthropic       = ["ANTHROPIC_API_KEY"]
    github-requests = ["REQUESTS_GITHUB_TOKEN"]
  }
}

resource "aws_secretsmanager_secret" "this" {
  for_each = local.secrets

  name                    = "${var.project_name}-${var.environment}/${each.key}"
  description             = "JSON with ${join(", ", each.value)}"
  recovery_window_in_days = 30

  # Losing the encryption keys makes staff's second factors unreadable, for example.
  lifecycle {
    prevent_destroy = true
  }
}
