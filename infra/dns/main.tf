# The domain's DNS zone, for every environment. In a folder of its own: staging is destroyed after
# use, and a new zone would get new name servers, which someone would have to enter at the
# registrar again.

provider "aws" {
  region = "eu-central-1"

  default_tags {
    tags = {
      Project   = var.project_name
      Stack     = "dns"
      ManagedBy = "terraform"
    }
  }
}

resource "aws_route53_zone" "this" {
  name    = var.domain_name
  comment = "Managed by Terraform (infra/dns)"

  lifecycle {
    prevent_destroy = true
  }
}
