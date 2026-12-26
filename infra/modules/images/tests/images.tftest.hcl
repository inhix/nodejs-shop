# Runs without AWS credentials: with a mock provider, `apply` only computes values.

mock_provider "aws" {
  mock_data "aws_caller_identity" {
    defaults = { account_id = "123456789012" }
  }

  mock_resource "aws_s3_bucket" {
    defaults = {
      arn                         = "arn:aws:s3:::shop-test-images-123456789012"
      bucket_regional_domain_name = "shop-test-images-123456789012.s3.eu-central-1.amazonaws.com"
    }
  }
}

variables {
  name         = "shop-test"
  admin_origin = "https://admin.shop.example"
}

run "is_private_and_encrypted" {
  command = apply

  assert {
    condition     = aws_s3_bucket.this.bucket == "shop-test-images-123456789012"
    error_message = "The name must include the account ID."
  }

  assert {
    condition = alltrue([
      aws_s3_bucket_public_access_block.this.block_public_acls,
      aws_s3_bucket_public_access_block.this.block_public_policy,
      aws_s3_bucket_public_access_block.this.ignore_public_acls,
      aws_s3_bucket_public_access_block.this.restrict_public_buckets,
    ])
    error_message = "All public access must be blocked."
  }

  assert {
    condition     = one(aws_s3_bucket_ownership_controls.this.rule).object_ownership == "BucketOwnerEnforced"
    error_message = "ACLs must be disabled."
  }

  assert {
    condition     = one(one(aws_s3_bucket_server_side_encryption_configuration.this.rule).apply_server_side_encryption_by_default).sse_algorithm == "AES256"
    error_message = "Photos must be encrypted at rest."
  }

  assert {
    condition = jsondecode(aws_s3_bucket_policy.this.policy).Statement == [
      {
        Sid       = "DenyRequestsWithoutTLS"
        Effect    = "Deny"
        Principal = "*"
        Action    = "s3:*"
        Resource  = ["arn:aws:s3:::shop-test-images-123456789012", "arn:aws:s3:::shop-test-images-123456789012/*"]
        Condition = { Bool = { "aws:SecureTransport" = "false" } }
      },
    ]
    error_message = "The policy must deny requests without TLS, and allow nothing."
  }
}

run "only_the_admin_uploads" {
  command = apply

  assert {
    condition = [for rule in aws_s3_bucket_cors_configuration.this.cors_rule : {
      origins = tolist(rule.allowed_origins)
      methods = tolist(rule.allowed_methods)
      }] == [{
      origins = tolist(["https://admin.shop.example"])
      methods = tolist(["POST"])
    }]
    error_message = "Only the admin's page may upload, and only with a signed form."
  }

  assert {
    condition     = output.upload_url == "https://shop-test-images-123456789012.s3.eu-central-1.amazonaws.com"
    error_message = "The admin must send photos to the bucket's own address."
  }
}

run "deleted_photos_come_back_as_long_as_the_database_does" {
  command = apply

  assert {
    condition = (
      aws_s3_bucket_versioning.this.versioning_configuration[0].status == "Enabled" &&
      aws_s3_bucket_lifecycle_configuration.this.rule[0].status == "Enabled" &&
      aws_s3_bucket_lifecycle_configuration.this.rule[0].noncurrent_version_expiration[0].noncurrent_days == 14
    )
    error_message = "Deleted photos must be kept 14 days, and then removed."
  }

  assert {
    condition     = !aws_s3_bucket.this.force_destroy
    error_message = "A bucket with photos must not be deletable by accident."
  }
}

run "refuses_any_origin" {
  command = plan

  variables {
    admin_origin = "https://*"
  }

  expect_failures = [var.admin_origin]
}
