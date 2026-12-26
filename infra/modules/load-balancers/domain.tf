# One certificate for all addresses. AWS checks these records to prove that the domain is ours, and
# again each time it renews the certificate, so they stay.

resource "aws_acm_certificate" "this" {
  domain_name               = local.hosts.storefront
  subject_alternative_names = [local.hosts.www, local.hosts.admin, local.hosts.api]
  validation_method         = "DNS"

  tags = { Name = var.name }

  lifecycle {
    create_before_destroy = true # the listener needs one at every moment
  }
}

resource "aws_route53_record" "certificate" {
  for_each = toset(values(local.hosts))

  zone_id = var.zone_id
  name    = one([for o in aws_acm_certificate.this.domain_validation_options : o.resource_record_name if o.domain_name == each.key])
  type    = one([for o in aws_acm_certificate.this.domain_validation_options : o.resource_record_type if o.domain_name == each.key])
  records = [one([for o in aws_acm_certificate.this.domain_validation_options : o.resource_record_value if o.domain_name == each.key])]
  ttl     = 300
}

# Waits until AWS has issued the certificate.
resource "aws_acm_certificate_validation" "this" {
  certificate_arn         = aws_acm_certificate.this.arn
  validation_record_fqdns = [for record in aws_route53_record.certificate : record.fqdn]
}

resource "aws_route53_record" "host" {
  for_each = local.hosts

  zone_id = var.zone_id
  name    = each.value
  type    = "A"

  alias {
    name                   = aws_lb.public.dns_name
    zone_id                = aws_lb.public.zone_id
    evaluate_target_health = false # there is no second place to send visitors to
  }
}
