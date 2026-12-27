# Lets GitHub Actions sign in with short-lived credentials: no access keys in GitHub (ADR 0010). By itself
# this allows nothing. The only role that trusts it is the one that releases, in infra/registry.

resource "aws_iam_openid_connect_provider" "github" {
  url            = "https://token.actions.githubusercontent.com"
  client_id_list = ["sts.amazonaws.com"]
  # No thumbprint_list: AWS validates GitHub's certificate against its own trusted CAs.
}
