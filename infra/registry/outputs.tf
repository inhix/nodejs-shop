output "repository_urls" {
  description = "Where the release pushes each app's image."
  value       = { for app, repository in aws_ecr_repository.this : app => repository.repository_url }
}
