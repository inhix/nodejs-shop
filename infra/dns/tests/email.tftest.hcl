# Runs without AWS credentials: with a mock provider, `apply` only computes values.

mock_provider "aws" {
  mock_data "aws_caller_identity" {
    defaults = { account_id = "123456789012" }
  }

  mock_data "aws_region" {
    defaults = { region = "eu-central-1" }
  }

  mock_resource "aws_sesv2_email_identity" {
    defaults = { dkim_signing_attributes = { tokens = ["one", "two", "three"] } }
  }

  mock_resource "aws_sns_topic" {
    defaults = { arn = "arn:aws:sns:eu-central-1:123456789012:problems" }
  }

  mock_resource "aws_kms_key" {
    defaults = { arn = "arn:aws:kms:eu-central-1:123456789012:key/mock" }
  }
}

variables {
  domain_name = "shop.example"
  alert_email = "owner@shop.example"
}

run "proves_that_emails_are_ours_without_touching_the_domain_itself" {
  command = apply

  assert {
    condition = merge(
      { for record in aws_route53_record.dkim : "${record.type} ${record.name}" => one(record.records) },
      { for record in aws_route53_record.mail_from : "${record.type} ${record.name}" => one(record.records) },
      { "TXT ${aws_route53_record.dmarc.name}" = one(aws_route53_record.dmarc.records) },
      ) == {
      "CNAME one._domainkey.staging.shop.example"   = "one.dkim.amazonses.com"
      "CNAME two._domainkey.staging.shop.example"   = "two.dkim.amazonses.com"
      "CNAME three._domainkey.staging.shop.example" = "three.dkim.amazonses.com"
      "MX bounce.staging.shop.example"              = "10 feedback-smtp.eu-central-1.amazonses.com"
      "TXT bounce.staging.shop.example"             = "v=spf1 include:amazonses.com ~all"
      "TXT _dmarc.staging.shop.example"             = "v=DMARC1; p=reject; adkim=r; aspf=r"
    }
    error_message = "Unexpected records. The domain itself belongs to the real shop."
  }

  assert {
    condition     = aws_sesv2_email_identity.staging.email_identity == "staging.shop.example" && aws_sesv2_email_identity_mail_from_attributes.staging.mail_from_domain == "bounce.staging.shop.example"
    error_message = "Only staging's name may send."
  }

  assert {
    condition     = aws_sesv2_configuration_set.staging.configuration_set_name == "nodejs-shop-staging" && aws_sesv2_configuration_set.staging.delivery_options[0].tls_policy == "REQUIRE"
    error_message = "infra/staging looks for this name, and emails with links to orders travel encrypted."
  }
}

run "the_owner_hears_about_bounces_and_spam_reports" {
  command = apply

  assert {
    condition = (
      toset(aws_sesv2_configuration_set_event_destination.problems.event_destination[0].matching_event_types) == toset(["BOUNCE", "COMPLAINT"]) &&
      aws_sesv2_configuration_set_event_destination.problems.event_destination[0].enabled &&
      aws_sesv2_configuration_set_event_destination.problems.event_destination[0].sns_destination[0].topic_arn == aws_sns_topic.email_problems.arn &&
      aws_sns_topic_subscription.owner.topic_arn == aws_sns_topic.email_problems.arn &&
      aws_sns_topic_subscription.owner.protocol == "email" && aws_sns_topic_subscription.owner.endpoint == "owner@shop.example"
    )
    error_message = "Bounces and spam reports must reach the owner."
  }

  assert {
    condition     = toset(aws_sesv2_configuration_set.staging.suppression_options[0].suppressed_reasons) == toset(["BOUNCE", "COMPLAINT"])
    error_message = "SES must not write again to an address that bounced or complained."
  }
}

run "only_our_own_ses_writes_the_messages" {
  command = apply

  assert {
    condition = jsondecode(aws_sns_topic_policy.email_problems.policy).Statement == [{
      Effect    = "Allow"
      Principal = { Service = "ses.amazonaws.com" }
      Action    = "sns:Publish"
      Resource  = "arn:aws:sns:eu-central-1:123456789012:problems"
      Condition = {
        StringEquals = {
          "aws:SourceAccount" = "123456789012"
          "aws:SourceArn"     = "arn:aws:ses:eu-central-1:123456789012:configuration-set/nodejs-shop-staging"
        }
      }
    }]
    error_message = "Nobody else may send messages to the owner this way."
  }

  # Without this right SES fails silently, and the owner would hear nothing.
  assert {
    condition = [
      for statement in jsondecode(aws_kms_key.email_problems.policy).Statement : [statement.Action, statement.Condition]
      if try(statement.Principal.Service, "") == "ses.amazonaws.com"
    ] == [[["kms:GenerateDataKey*", "kms:Decrypt"], { StringEquals = { "aws:SourceAccount" = "123456789012" } }]] && aws_sns_topic.email_problems.kms_master_key_id == aws_kms_key.email_problems.arn
    error_message = "SES needs the key that encrypts the messages."
  }
}

run "refuses_something_that_is_no_address" {
  command = plan

  variables {
    alert_email = "owner"
  }

  expect_failures = [var.alert_email]
}
