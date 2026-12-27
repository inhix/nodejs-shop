# Staging's email (ADR 0023), sent by Amazon SES from staging.<domain>. In this folder because confirming a
# domain can take up to three days, and staging is destroyed after use. The domain itself and its email
# are not touched: the real shop sends another way (ADR 0043).

data "aws_caller_identity" "current" {}
data "aws_region" "current" {}

locals {
  name       = "${var.project_name}-staging"
  email_host = "staging.${var.domain_name}"
}

resource "aws_sesv2_configuration_set" "staging" {
  configuration_set_name = local.name

  # Emails carry links that open an order, so they travel encrypted or not at all.
  delivery_options {
    tls_policy = "REQUIRE"
  }

  # After a bounce or a spam report SES does not write to that address again.
  suppression_options {
    suppressed_reasons = ["BOUNCE", "COMPLAINT"]
  }
}

resource "aws_sesv2_email_identity" "staging" {
  email_identity = local.email_host

  dkim_signing_attributes {
    next_signing_key_length = "RSA_2048_BIT"
  }
}

# DKIM: a signature that proves the email comes from this domain. There are always three keys.
# eu-central-1 uses this address without the region in it (docs/vendor/aws/ses.md).
resource "aws_route53_record" "dkim" {
  count = 3

  zone_id = aws_route53_zone.this.zone_id
  name    = "${aws_sesv2_email_identity.staging.dkim_signing_attributes[0].tokens[count.index]}._domainkey.${local.email_host}"
  type    = "CNAME"
  ttl     = 1800
  records = ["${aws_sesv2_email_identity.staging.dkim_signing_attributes[0].tokens[count.index]}.dkim.amazonses.com"]
}

# SPF: which servers may send. It belongs to the address that bounces go to, a name of its own.
resource "aws_sesv2_email_identity_mail_from_attributes" "staging" {
  email_identity         = aws_sesv2_email_identity.staging.email_identity
  mail_from_domain       = "bounce.${local.email_host}"
  behavior_on_mx_failure = "USE_DEFAULT_VALUE" # DKIM is enough for DMARC, so emails need not wait
}

resource "aws_route53_record" "mail_from" {
  for_each = {
    MX  = "10 feedback-smtp.${data.aws_region.current.region}.amazonses.com"
    TXT = "v=spf1 include:amazonses.com ~all"
  }

  zone_id = aws_route53_zone.this.zone_id
  name    = aws_sesv2_email_identity_mail_from_attributes.staging.mail_from_domain
  type    = each.key
  ttl     = 1800
  records = [each.value]
}

# DMARC: what to do with an email that claims to come from here without that proof. Refused from the
# start: nothing else ever sent from this name.
resource "aws_route53_record" "dmarc" {
  zone_id = aws_route53_zone.this.zone_id
  name    = "_dmarc.${local.email_host}"
  type    = "TXT"
  ttl     = 1800
  records = ["v=DMARC1; p=reject; adkim=r; aspf=r"]
}

# The owner gets an email about each bounce and spam report. Without this SES would send them to the
# sender's address, which nobody reads.
resource "aws_sesv2_email_identity_feedback_attributes" "staging" {
  email_identity           = aws_sesv2_email_identity.staging.email_identity
  email_forwarding_enabled = false

  depends_on = [aws_sesv2_configuration_set_event_destination.problems]
}

resource "aws_sesv2_configuration_set_event_destination" "problems" {
  configuration_set_name = aws_sesv2_configuration_set.staging.configuration_set_name
  event_destination_name = "problems"

  event_destination {
    enabled              = true
    matching_event_types = ["BOUNCE", "COMPLAINT"]

    sns_destination {
      topic_arn = aws_sns_topic.email_problems.arn
    }
  }

  depends_on = [aws_sns_topic_policy.email_problems] # SES tries it at once
}

resource "aws_sns_topic" "email_problems" {
  name              = "${local.name}-email-problems"
  kms_master_key_id = aws_kms_key.email_problems.arn
}

resource "aws_sns_topic_subscription" "owner" {
  topic_arn = aws_sns_topic.email_problems.arn
  protocol  = "email"
  endpoint  = var.alert_email
}

locals {
  # Only our own SES.
  from_our_ses = {
    StringEquals = {
      "aws:SourceAccount" = data.aws_caller_identity.current.account_id
      "aws:SourceArn"     = "arn:aws:ses:${data.aws_region.current.region}:${data.aws_caller_identity.current.account_id}:configuration-set/${local.name}"
    }
  }
}

resource "aws_sns_topic_policy" "email_problems" {
  arn = aws_sns_topic.email_problems.arn

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect    = "Allow"
        Principal = { Service = "ses.amazonaws.com" }
        Action    = "sns:Publish"
        Resource  = aws_sns_topic.email_problems.arn
        Condition = local.from_our_ses
      },
    ]
  })
}

# The messages name customers, so they are stored encrypted. AWS's own key for SNS does not let SES in,
# therefore one of ours, about 1 USD a month. If SES may not use it, messages are lost without an error:
# docs/runbooks/staging.md has a test.
resource "aws_kms_key" "email_problems" {
  description         = "Messages about bounced emails"
  enable_key_rotation = true

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid       = "ManagedByThisAccount"
        Effect    = "Allow"
        Principal = { AWS = "arn:aws:iam::${data.aws_caller_identity.current.account_id}:root" }
        Action    = "kms:*"
        Resource  = "*"
      },
      {
        Sid       = "SesWritesMessages"
        Effect    = "Allow"
        Principal = { Service = "ses.amazonaws.com" }
        Action    = ["kms:GenerateDataKey*", "kms:Decrypt"]
        Resource  = "*"
        Condition = { StringEquals = { "aws:SourceAccount" = data.aws_caller_identity.current.account_id } }
      },
    ]
  })
}
