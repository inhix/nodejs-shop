# What each program reads at start, with the names of .env.example. NODE_ENV, HOST and PORT are in the
# images.

locals {
  # The names inside each secret; infra/secrets lists them for whoever fills them in.
  secret_names = {
    database-app       = ["DATABASE_URL"]
    redis              = ["REDIS_URL"]
    encryption-keys    = ["ORDER_TOKEN_KEY", "SECOND_FACTOR_KEY"]
    monobank           = ["MONOBANK_TOKEN"]
    liqpay             = ["LIQPAY_PUBLIC_KEY", "LIQPAY_PRIVATE_KEY"]
    nova-poshta        = ["NOVA_POSHTA_API_KEY"]
    checkbox           = ["CHECKBOX_LICENSE_KEY", "CHECKBOX_CASHIER_PIN"]
    anthropic          = ["ANTHROPIC_API_KEY"]
    github-requests    = ["REQUESTS_GITHUB_TOKEN"]
    storefront-refresh = ["STOREFRONT_REFRESH_SECRET"] # refresh-key.tf
  }

  # ECS puts one value of the secret's JSON into each variable: "<secret>:<name>::".
  secret_settings = merge(local.usual_secret_settings, {
    migration = {
      DATABASE_URL     = "${var.secret_arns["database-owner"]}:DATABASE_URL::"
      APP_DATABASE_URL = "${var.secret_arns["database-app"]}:DATABASE_URL::" # for setup-app-user
    }
  })
  usual_secret_settings = {
    for service, needs in merge(local.services, { operator = local.one_off.operator }) : service => merge([
      for secret in needs.secrets : {
        for name in local.secret_names[secret] : name => "${local.secrets[secret]}:${name}::"
      } if contains(keys(local.secrets), secret)
    ]...)
  }

  worker_environment = merge(
    var.api_settings,
    {
      SHOP_ENV          = var.shop_env
      S3_BUCKET         = var.image_bucket.name
      S3_PRIVATE_BUCKET = var.private_bucket.name
      S3_REGION         = data.aws_region.current.region
      ASSETS_BASE_URL   = var.images_url
      STOREFRONT_URL    = var.urls.storefront
      PUBLIC_API_URL    = var.urls.api
      EMAIL_SENDER      = "ses"
      SES_REGION        = data.aws_region.current.region
      TRUST_PROXY       = join(",", var.trusted_proxy_cidrs)
      # Customers may choose the providers whose keys are here.
      CARD_PAYMENT_PROVIDERS = join(",", [
        for provider in ["monobank", "liqpay"] : provider if contains(keys(var.secret_arns), provider)
      ])
    },
    local.error_reports,
    var.email_configuration_set == null ? {} : { SES_CONFIGURATION_SET = var.email_configuration_set.name },
  )

  # For all four programs. The release adds SHOP_VERSION.
  error_reports = var.error_reports_dsn == null ? {} : { SENTRY_DSN = var.error_reports_dsn }

  site_environment = merge(local.error_reports, {
    API_URL         = var.internal_api_url
    ASSETS_BASE_URL = var.images_url
    # Fargate sets HOSTNAME to the task's own name. Next.js would then listen only there, and the
    # health check inside the task would never reach it.
    HOSTNAME = "0.0.0.0"
  })

  environment = {
    api = merge(
      local.worker_environment,
      var.requests_repository == null ? {} : { REQUESTS_GITHUB_REPOSITORY = var.requests_repository },
    )
    worker     = local.worker_environment
    operator   = local.worker_environment
    migration  = {}
    storefront = merge(var.storefront_settings, local.site_environment, { STOREFRONT_URL = var.urls.storefront })
    admin      = merge(local.site_environment, { IMAGE_UPLOAD_URL = var.image_bucket.upload_url })
  }
}
