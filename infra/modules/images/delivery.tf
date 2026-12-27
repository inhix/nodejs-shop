# Customers load the photos through CloudFront, AWS's delivery network, from a server near them. Only
# it may read the bucket.

# CloudFront takes certificates from this region only.
resource "aws_acm_certificate" "this" {
  region = "us-east-1"

  domain_name       = var.host
  validation_method = "DNS"

  tags = { Name = "${var.name}-images" }

  lifecycle {
    create_before_destroy = true # CloudFront needs one at every moment
  }
}

# AWS checks this record again each time it renews the certificate, so it stays.
resource "aws_route53_record" "certificate" {
  zone_id = var.zone_id
  name    = one(aws_acm_certificate.this.domain_validation_options).resource_record_name
  type    = one(aws_acm_certificate.this.domain_validation_options).resource_record_type
  records = [one(aws_acm_certificate.this.domain_validation_options).resource_record_value]
  ttl     = 300
}

resource "aws_acm_certificate_validation" "this" {
  region = "us-east-1"

  certificate_arn         = aws_acm_certificate.this.arn
  validation_record_fqdns = [aws_route53_record.certificate.fqdn]
}

# CloudFront signs its requests to the bucket; the bucket's policy lets in this distribution only.
resource "aws_cloudfront_origin_access_control" "this" {
  name                              = "${var.name}-images"
  origin_access_control_origin_type = "s3"
  signing_behavior                  = "always"
  signing_protocol                  = "sigv4"
}

# Browsers may keep a photo for a year (the API writes that on the file). CloudFront asks again after a
# day, so that a deleted photo does not stay online for longer.
resource "aws_cloudfront_cache_policy" "this" {
  name        = "${var.name}-images"
  min_ttl     = 0
  default_ttl = 86400
  max_ttl     = 86400

  # A photo is the same whatever else a request says.
  parameters_in_cache_key_and_forwarded_to_origin {
    cookies_config {
      cookie_behavior = "none"
    }
    headers_config {
      header_behavior = "none"
    }
    query_strings_config {
      query_string_behavior = "none"
    }
  }
}

resource "aws_cloudfront_response_headers_policy" "this" {
  name = "${var.name}-images"

  security_headers_config {
    # Staff upload these files: a browser must not take one for a web page.
    content_type_options {
      override = true
    }

    strict_transport_security {
      access_control_max_age_sec = 31536000
      override                   = true
    }
  }

  dynamic "custom_headers_config" {
    for_each = var.indexable ? [] : ["noindex, nofollow"]

    content {
      items {
        header   = "X-Robots-Tag"
        value    = custom_headers_config.value
        override = true
      }
    }
  }
}

# No firewall and no visitor logs: there are only pictures here that the shop shows to everybody, and
# nothing to break into. Both would cost money, and logs would collect visitors' IP addresses. Accepted
# by the repository owner on 2026-12-27 (#648).
#trivy:ignore:AWS-0010:exp:2027-06-26
#trivy:ignore:AWS-0011:exp:2027-06-26
resource "aws_cloudfront_distribution" "this" {
  comment         = "${var.name} photos"
  enabled         = true
  aliases         = [var.host]
  is_ipv6_enabled = true
  http_version    = "http2and3"
  price_class     = "PriceClass_100" # the cheapest: Europe and North America

  origin {
    origin_id                = "photos"
    domain_name              = aws_s3_bucket.this.bucket_regional_domain_name
    origin_access_control_id = aws_cloudfront_origin_access_control.this.id
  }

  default_cache_behavior {
    target_origin_id           = "photos"
    allowed_methods            = ["GET", "HEAD"]
    cached_methods             = ["GET", "HEAD"]
    viewer_protocol_policy     = "redirect-to-https"
    cache_policy_id            = aws_cloudfront_cache_policy.this.id
    response_headers_policy_id = aws_cloudfront_response_headers_policy.this.id
  }

  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }

  viewer_certificate {
    acm_certificate_arn      = aws_acm_certificate_validation.this.certificate_arn
    minimum_protocol_version = "TLSv1.2_2021"
    ssl_support_method       = "sni-only"
  }

  tags = { Name = "${var.name}-images" }
}

resource "aws_route53_record" "host" {
  for_each = toset(["A", "AAAA"])

  zone_id = var.zone_id
  name    = var.host
  type    = each.key

  alias {
    name                   = aws_cloudfront_distribution.this.domain_name
    zone_id                = aws_cloudfront_distribution.this.hosted_zone_id
    evaluate_target_health = false # there is no second place to send visitors to
  }
}
