# Staging: on only while something is tested, then destroyed (ADR 0040).

provider "aws" {
  region = "eu-central-1"

  default_tags {
    tags = {
      Project   = var.project_name
      Stack     = "staging"
      ManagedBy = "terraform"
    }
  }
}

module "network" {
  source = "../modules/network"

  name       = "${var.project_name}-staging"
  cidr_block = "10.20.0.0/16"
}

# Made once by infra/dns.
data "aws_route53_zone" "this" {
  name = var.domain_name
}

module "load_balancers" {
  source = "../modules/load-balancers"

  name                   = "${var.project_name}-staging"
  vpc_id                 = module.network.vpc_id
  public_subnet_ids      = module.network.public_subnet_ids
  application_subnet_ids = module.network.application_subnet_ids
  security_group_ids     = module.network.security_group_ids
  domain_name            = "staging.${var.domain_name}"
  zone_id                = data.aws_route53_zone.this.zone_id
  allowed_cidrs          = var.allowed_cidrs
  deletion_protection    = false # destroyed after use
}

module "database" {
  source = "../modules/database"

  name              = "${var.project_name}-staging"
  subnet_ids        = module.network.data_subnet_ids
  security_group_id = module.network.security_group_ids["postgres"]
  instance_class    = "db.t4g.micro"
  standby           = false
  disposable        = true # destroyed after use, data included
}

module "redis" {
  source = "../modules/redis"

  name              = "${var.project_name}-staging"
  subnet_ids        = module.network.data_subnet_ids
  security_group_id = module.network.security_group_ids["redis"]
  node_type         = "cache.t4g.micro"
  disposable        = true
}

module "images" {
  source = "../modules/images"

  name         = "${var.project_name}-staging"
  admin_origin = module.load_balancers.urls.admin
  disposable   = true
}

# Made once by infra/registry and infra/secrets, which outlive this environment.
data "aws_ecr_repository" "this" {
  for_each = toset(["api", "storefront", "admin"])

  name = "${var.project_name}-staging/${each.key}"
}

data "aws_secretsmanager_secret" "this" {
  for_each = toset(var.provider_secrets)

  name = "${var.project_name}-staging/${each.key}"
}

module "services" {
  source = "../modules/services"

  name             = "${var.project_name}-staging"
  image_bucket_arn = module.images.bucket_arn
  repository_arns  = { for app, repository in data.aws_ecr_repository.this : app => repository.arn }
  secret_arns = merge(
    { for name, secret in data.aws_secretsmanager_secret.this : name => secret.arn },
    { for user, arn in module.database.secret_arns : "database-${user}" => arn },
    { redis = module.redis.secret_arn },
  )
}
