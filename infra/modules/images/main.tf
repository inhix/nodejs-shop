# The bucket for product and category photos (ADR 0015). Private: customers get the photos through
# CloudFront (delivery.tf).

data "aws_caller_identity" "current" {}

resource "aws_s3_bucket" "this" {
  # Bucket names are unique across all of AWS, so the account's number is part of it.
  bucket        = "${var.name}-images-${data.aws_caller_identity.current.account_id}"
  force_destroy = var.disposable # otherwise AWS refuses to delete a bucket with files in it
}

resource "aws_s3_bucket_public_access_block" "this" {
  bucket = aws_s3_bucket.this.id

  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_ownership_controls" "this" {
  bucket = aws_s3_bucket.this.id

  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

# Pictures the shop shows to everybody, encrypted with AWS's own key. A key of ours would protect
# nothing more. Accepted by the repository owner on 2026-12-26 (#607).
#trivy:ignore:AWS-0132:exp:2027-06-26
resource "aws_s3_bucket_server_side_encryption_configuration" "this" {
  bucket = aws_s3_bucket.this.id

  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

# Deleted photos stay recoverable as long as the database's backups: a restored database may name
# photos that were deleted since.
resource "aws_s3_bucket_versioning" "this" {
  bucket = aws_s3_bucket.this.id

  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_lifecycle_configuration" "this" {
  bucket = aws_s3_bucket.this.id

  rule {
    id     = "remove-deleted-photos"
    status = "Enabled"

    filter {}

    noncurrent_version_expiration {
      noncurrent_days = var.keep_deleted_days
    }

    # What is left of a deleted photo once its last version is gone.
    expiration {
      expired_object_delete_marker = true
    }

    abort_incomplete_multipart_upload {
      days_after_initiation = 1
    }
  }

  depends_on = [aws_s3_bucket_versioning.this]
}

resource "aws_s3_bucket_policy" "this" {
  bucket = aws_s3_bucket.this.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid       = "DenyRequestsWithoutTLS"
        Effect    = "Deny"
        Principal = "*"
        Action    = "s3:*"
        Resource  = [aws_s3_bucket.this.arn, "${aws_s3_bucket.this.arn}/*"]
        Condition = { Bool = { "aws:SecureTransport" = "false" } }
      },
      {
        Sid       = "OurCloudFrontReadsPhotos"
        Effect    = "Allow"
        Principal = { Service = "cloudfront.amazonaws.com" }
        Action    = "s3:GetObject"
        Resource  = "${aws_s3_bucket.this.arn}/*"
        Condition = { StringEquals = { "aws:SourceArn" = aws_cloudfront_distribution.this.arn } }
      },
    ]
  })

  depends_on = [aws_s3_bucket_public_access_block.this]
}

# Staff's browsers send photos straight here with a form the API signed (ADR 0015). The signature
# is what protects the bucket; this lets the admin's page, and no other, read the answer.
resource "aws_s3_bucket_cors_configuration" "this" {
  bucket = aws_s3_bucket.this.id

  cors_rule {
    allowed_origins = [var.admin_origin]
    allowed_methods = ["POST"]
    max_age_seconds = 3600
  }
}
