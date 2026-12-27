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

  mock_resource "aws_acm_certificate" {
    defaults = {
      arn = "arn:aws:acm:us-east-1:123456789012:certificate/00000000-0000-0000-0000-000000000000"
      domain_validation_options = [
        { domain_name = "images.shop.example", resource_record_name = "_1.images.shop.example", resource_record_type = "CNAME", resource_record_value = "v1.acm" },
      ]
    }
  }

  mock_resource "aws_cloudfront_distribution" {
    defaults = {
      arn            = "arn:aws:cloudfront::123456789012:distribution/E1"
      domain_name    = "d1.cloudfront.test"
      hosted_zone_id = "ZCLOUDFRONT"
    }
  }

  mock_resource "aws_cloudfront_origin_access_control" {
    defaults = { id = "access" }
  }

  mock_resource "aws_cloudfront_cache_policy" {
    defaults = { id = "cache" }
  }

  mock_resource "aws_cloudfront_response_headers_policy" {
    defaults = { id = "headers" }
  }
}

variables {
  name         = "shop-test"
  admin_origin = "https://admin.shop.example"
  host         = "images.shop.example"
  zone_id      = "Z123"
  indexable    = true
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
      {
        Sid       = "OurCloudFrontReadsPhotos"
        Effect    = "Allow"
        Principal = { Service = "cloudfront.amazonaws.com" }
        Action    = "s3:GetObject"
        Resource  = "arn:aws:s3:::shop-test-images-123456789012/*"
        Condition = { StringEquals = { "aws:SourceArn" = "arn:aws:cloudfront::123456789012:distribution/E1" } }
      },
    ]
    error_message = "The policy must deny requests without TLS, and let only our CloudFront read."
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

run "customers_get_photos_from_cloudfront" {
  command = apply

  assert {
    condition = (
      output.url == "https://images.shop.example" &&
      aws_cloudfront_distribution.this.enabled &&
      tolist(aws_cloudfront_distribution.this.aliases) == tolist(["images.shop.example"]) &&
      { for type, record in aws_route53_record.host : type => "${record.name} ${record.alias[0].zone_id} ${record.alias[0].name}" } == {
        A    = "images.shop.example ZCLOUDFRONT d1.cloudfront.test"
        AAAA = "images.shop.example ZCLOUDFRONT d1.cloudfront.test"
      }
    )
    error_message = "The address must lead to CloudFront."
  }

  assert {
    condition = (
      one(aws_cloudfront_distribution.this.origin).domain_name == "shop-test-images-123456789012.s3.eu-central-1.amazonaws.com" &&
      one(aws_cloudfront_distribution.this.origin).origin_access_control_id == "access" &&
      aws_cloudfront_origin_access_control.this.signing_behavior == "always"
    )
    error_message = "CloudFront must sign its requests, or the private bucket refuses them."
  }

  assert {
    condition = (
      aws_cloudfront_distribution.this.default_cache_behavior[0].viewer_protocol_policy == "redirect-to-https" &&
      aws_cloudfront_distribution.this.viewer_certificate[0].minimum_protocol_version == "TLSv1.2_2021" &&
      aws_acm_certificate.this.region == "us-east-1" &&
      aws_acm_certificate_validation.this.region == "us-east-1"
    )
    error_message = "Photos need HTTPS, with a certificate from the one region CloudFront accepts."
  }

  assert {
    condition     = aws_cloudfront_distribution.this.default_cache_behavior[0].allowed_methods == toset(["GET", "HEAD"])
    error_message = "Nobody may write through CloudFront."
  }
}

run "a_deleted_photo_is_gone_after_a_day" {
  command = apply

  assert {
    condition = (
      aws_cloudfront_distribution.this.default_cache_behavior[0].cache_policy_id == "cache" &&
      aws_cloudfront_cache_policy.this.max_ttl == 86400
    )
    error_message = "CloudFront must ask the bucket again after a day."
  }
}

run "photos_are_never_read_as_web_pages" {
  command = apply

  assert {
    condition = (
      aws_cloudfront_distribution.this.default_cache_behavior[0].response_headers_policy_id == "headers" &&
      aws_cloudfront_response_headers_policy.this.security_headers_config[0].content_type_options[0].override
    )
    error_message = "Every answer needs X-Content-Type-Options: nosniff."
  }

  assert {
    condition     = length(aws_cloudfront_response_headers_policy.this.custom_headers_config) == 0
    error_message = "The shop's own photos may be in search results."
  }
}

run "stays_out_of_search_results_when_told" {
  command = apply

  variables {
    indexable = false
  }

  assert {
    condition = [for item in one(aws_cloudfront_response_headers_policy.this.custom_headers_config).items : "${item.header}: ${item.value}"] == [
      "X-Robots-Tag: noindex, nofollow",
    ]
    error_message = "Search engines must be told to ignore the photos."
  }
}
