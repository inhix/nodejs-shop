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
  worker_cidrs           = [for ip in module.network.outgoing_ips : "${ip}/32"]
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
  host         = "images.staging.${var.domain_name}"
  zone_id      = data.aws_route53_zone.this.zone_id
  indexable    = false
  disposable   = true
}

module "private_photos" {
  source = "../modules/private-photos"

  name       = "${var.project_name}-staging"
  disposable = true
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

# Made once by infra/dns.
data "aws_sesv2_configuration_set" "this" {
  configuration_set_name = "${var.project_name}-staging"
}

module "services" {
  source = "../modules/services"

  name     = "${var.project_name}-staging"
  shop_env = "staging"
  copies   = 1

  disposable = true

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
  email_configuration_set = {
    name = data.aws_sesv2_configuration_set.this.configuration_set_name
    arn  = data.aws_sesv2_configuration_set.this.arn
  }

  urls                = module.load_balancers.urls
  internal_api_url    = module.load_balancers.internal_api_url
  target_group_arns   = module.load_balancers.target_group_arns
  subnet_ids          = module.network.application_subnet_ids
  security_group_ids  = module.network.security_group_ids
  trusted_proxy_cidrs = module.network.trusted_proxy_cidrs

  api_settings        = var.api_settings
  storefront_settings = { STOREFRONT_INDEXABLE = "false" } # never in search results
  requests_repository = var.requests_repository
  error_reports_dsn   = var.error_reports_dsn
}
