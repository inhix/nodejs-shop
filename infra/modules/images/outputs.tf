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

output "disposable" {
  description = "Whether the photos are deleted together with the bucket."
  value       = aws_s3_bucket.this.force_destroy
}
