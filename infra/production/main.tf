# Production: written and tested here, applied only from the owner's private copy of this
# repository (ADR 0040).

provider "aws" {
  region = "eu-central-1"

  default_tags {
    tags = {
      Project   = var.project_name
      Stack     = "production"
      ManagedBy = "terraform"
    }
  }
}

module "network" {
  source = "../modules/network"

  name       = "${var.project_name}-production"
  cidr_block = "10.10.0.0/16"
}

# Made once by infra/dns.
data "aws_route53_zone" "this" {
  name = var.domain_name
}

module "load_balancers" {
  source = "../modules/load-balancers"

  name                   = "${var.project_name}-production"
  vpc_id                 = module.network.vpc_id
  public_subnet_ids      = module.network.public_subnet_ids
  application_subnet_ids = module.network.application_subnet_ids
  security_group_ids     = module.network.security_group_ids
  domain_name            = var.domain_name
  zone_id                = data.aws_route53_zone.this.zone_id
}

module "database" {
  source = "../modules/database"

  name              = "${var.project_name}-production"
  subnet_ids        = module.network.data_subnet_ids
  security_group_id = module.network.security_group_ids["postgres"]
  instance_class    = "db.t4g.small"
  standby           = true
}

module "redis" {
  source = "../modules/redis"

  name              = "${var.project_name}-production"
  subnet_ids        = module.network.data_subnet_ids
  security_group_id = module.network.security_group_ids["redis"]
  node_type         = "cache.t4g.small"
}

module "images" {
  source = "../modules/images"

  name         = "${var.project_name}-production"
  admin_origin = module.load_balancers.urls.admin
}
