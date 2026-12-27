output "state_bucket" {
  description = "S3 bucket for Terraform state; use it in each stack's backend.hcl."
  value       = aws_s3_bucket.state.bucket
}

output "github_oidc_provider_arn" {
  description = "IAM OIDC provider for GitHub Actions; the release role trusts it."
  value       = aws_iam_openid_connect_provider.github.arn
}
