output "bucket" {
  description = "S3_BUCKET of the API and the worker."
  value       = aws_s3_bucket.this.bucket
}

output "bucket_arn" {
  description = "For the rights of the API and the worker."
  value       = aws_s3_bucket.this.arn
}

output "upload_url" {
  description = "IMAGE_UPLOAD_URL of the admin: where staff's browsers send photos."
  value       = "https://${aws_s3_bucket.this.bucket_regional_domain_name}"
}

output "url" {
  description = "ASSETS_BASE_URL of the programs: where customers load the photos from."
  value       = "https://${var.host}"
}

output "indexable" {
  description = "Whether search engines may list the photos."
  value       = var.indexable
}

output "disposable" {
  description = "Whether the photos are deleted together with the bucket."
  value       = aws_s3_bucket.this.force_destroy
}
