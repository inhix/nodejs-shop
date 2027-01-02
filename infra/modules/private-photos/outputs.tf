output "bucket" {
  description = "S3_PRIVATE_BUCKET of the API and the worker."
  value       = aws_s3_bucket.this.bucket
}

output "bucket_arn" {
  description = "For the rights of the API and the worker."
  value       = aws_s3_bucket.this.arn
}
