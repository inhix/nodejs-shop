output "repository_urls" {
  description = "Where the release pushes each app's image."
  value       = { for app, repository in aws_ecr_repository.this : app => repository.repository_url }
}

output "deploy_role_arn" {
  description = "For the release workflow: the secret AWS_DEPLOY_ROLE of the GitHub environment."
  value       = aws_iam_role.deploy.arn
}
