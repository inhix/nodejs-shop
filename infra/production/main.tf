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
  host         = "images.${var.domain_name}"
  zone_id      = data.aws_route53_zone.this.zone_id
  indexable    = true
}

module "private_photos" {
  source = "../modules/private-photos"

  name = "${var.project_name}-production"
}

# Made once by infra/registry and infra/secrets, which outlive this environment.
data "aws_ecr_repository" "this" {
  for_each = toset(["api", "storefront", "admin"])

  name = "${var.project_name}-production/${each.key}"
}

data "aws_secretsmanager_secret" "this" {
  for_each = toset(var.provider_secrets)

  name = "${var.project_name}-production/${each.key}"
}

module "services" {
  source = "../modules/services"

  name     = "${var.project_name}-production"
  shop_env = "production"
  copies   = 2

  repositories = {
    for app, repository in data.aws_ecr_repository.this :
    app => { arn = repository.arn, url = repository.repository_url }
  }
  secret_arns = merge(
    { for name, secret in data.aws_secretsmanager_secret.this : name => secret.arn },
    { for user, arn in module.database.secret_arns : "database-${user}" => arn },
    { redis = module.redis.secret_arn },
  )

  image_bucket = {
    name       = module.images.bucket
    arn        = module.images.bucket_arn
    upload_url = module.images.upload_url
  }
  private_bucket = {
    name = module.private_photos.bucket
    arn  = module.private_photos.bucket_arn
  }
  images_url = module.images.url

  urls                = module.load_balancers.urls
  internal_api_url    = module.load_balancers.internal_api_url
  target_group_arns   = module.load_balancers.target_group_arns
  subnet_ids          = module.network.application_subnet_ids
  security_group_ids  = module.network.security_group_ids
  trusted_proxy_cidrs = module.network.trusted_proxy_cidrs

  api_settings        = var.api_settings
  storefront_settings = var.storefront_settings
  requests_repository = var.requests_repository
}
