# Runs without AWS credentials: with a mock provider, `apply` only computes values.

mock_provider "aws" {
  mock_data "aws_caller_identity" {
    defaults = { account_id = "123456789012" }
  }

  mock_data "aws_region" {
    defaults = { region = "eu-central-1" }
  }

  mock_resource "aws_cloudwatch_log_group" {
    defaults = { arn = "arn:logs" }
  }

  mock_resource "aws_secretsmanager_secret" {
    defaults = { arn = "arn:storefront-refresh" }
  }

  mock_resource "aws_iam_role" {
    defaults = { arn = "arn:aws:iam::123456789012:role/mock" }
  }
}

variables {
  name     = "shop-test"
  shop_env = "staging"
  copies   = 2

  email_configuration_set = { name = "emails", arn = "arn:emails" }

  private_bucket = { name = "private", arn = "arn:private" }
  image_bucket   = { name = "photos", arn = "arn:photos", upload_url = "https://upload.example" }
  images_url     = "https://images.shop.example"

  error_reports_dsn = "https://key@errors.shop.example/1"
  urls = {
    storefront = "https://shop.example"
    admin      = "https://admin.shop.example"
    api        = "https://api.shop.example"
  }
  internal_api_url    = "http://internal"
  trusted_proxy_cidrs = ["10.0.0.0/24", "10.0.1.0/24"]
  subnet_ids          = ["subnet-a", "subnet-b"]
  security_group_ids  = { api = "sg-api", worker = "sg-worker", storefront = "sg-storefront", admin = "sg-admin", migration = "sg-migration" }
  target_group_arns = {
    storefront   = "arn:aws:elasticloadbalancing:eu-central-1:123456789012:targetgroup/storefront"
    admin        = "arn:aws:elasticloadbalancing:eu-central-1:123456789012:targetgroup/admin"
    api-webhooks = "arn:aws:elasticloadbalancing:eu-central-1:123456789012:targetgroup/webhooks"
    api-internal = "arn:aws:elasticloadbalancing:eu-central-1:123456789012:targetgroup/internal"
  }
  repositories = {
    api        = { arn = "arn:repo-api", url = "registry/api" }
    storefront = { arn = "arn:repo-storefront", url = "registry/storefront" }
    admin      = { arn = "arn:repo-admin", url = "registry/admin" }
  }
  secret_arns = {
    database-owner  = "arn:database-owner"
    database-app    = "arn:database-app"
    redis           = "arn:redis"
    encryption-keys = "arn:encryption-keys"
    monobank        = "arn:monobank"
    nova-poshta     = "arn:nova-poshta"
    checkbox        = "arn:checkbox"
    anthropic       = "arn:anthropic"
  }
  api_settings = {
    NOVA_POSHTA_SENDER_REF         = "sender"
    NOVA_POSHTA_SENDER_CONTACT_REF = "contact"
    NOVA_POSHTA_SENDER_CITY_REF    = "city"
    NOVA_POSHTA_SENDER_ADDRESS_REF = "branch"
    NOVA_POSHTA_SENDER_PHONE       = "+380500000000"
    CHECKBOX_TAX_CODES             = ""
    CHECKBOX_COD_RECEIPTS          = "false"
    EMAIL_FROM                     = "no-reply@shop.example"
    SUPPORT_EMAIL                  = "support@shop.example"
    STAFF_ALERT_EMAIL              = "staff@shop.example"
  }
}

run "each_service_reads_only_its_own_secrets" {
  command = apply

  assert {
    condition = {
      for service, policy in aws_iam_role_policy.start : service => flatten([
        for statement in jsondecode(policy.policy).Statement : statement.Resource
        if contains(statement.Action, "secretsmanager:GetSecretValue")
      ])
      } == {
      # LiqPay and GitHub are not used here, so nobody may ask for them.
      api        = ["arn:database-app", "arn:redis", "arn:encryption-keys", "arn:monobank", "arn:nova-poshta", "arn:checkbox", "arn:anthropic"]
      worker     = ["arn:database-app", "arn:redis", "arn:encryption-keys", "arn:monobank", "arn:nova-poshta", "arn:checkbox", "arn:storefront-refresh"]
      storefront = ["arn:storefront-refresh"]
      admin      = []
      migration  = ["arn:database-owner", "arn:database-app"]
      operator   = ["arn:database-app", "arn:redis", "arn:encryption-keys", "arn:monobank", "arn:nova-poshta", "arn:checkbox"]
    }
    error_message = "Unexpected access to secrets. Only the migration may be the database's owner."
  }
}

run "each_service_fetches_only_its_own_image" {
  command = apply

  assert {
    condition = {
      for service, policy in aws_iam_role_policy.start : service => flatten([
        for statement in jsondecode(policy.policy).Statement : statement.Resource
        if contains(statement.Action, "ecr:BatchGetImage")
      ])
      } == {
      api        = ["arn:repo-api"]
      worker     = ["arn:repo-api"]
      storefront = ["arn:repo-storefront"]
      admin      = ["arn:repo-admin"]
      migration  = ["arn:repo-api"]
      operator   = ["arn:repo-api"]
    }
    error_message = "Unexpected access to images."
  }

  assert {
    condition = alltrue(flatten([
      for policy in aws_iam_role_policy.start : [
        for statement in jsondecode(policy.policy).Statement :
        statement.Action == ["ecr:GetAuthorizationToken"] || !contains(statement.Resource, "*")
      ]
    ]))
    error_message = "Only the registry's sign-in may be for everything."
  }
}

run "only_the_api_and_the_worker_reach_the_photos" {
  command = apply

  assert {
    condition = {
      for service, policy in aws_iam_role_policy.images : service => {
        for statement in jsondecode(policy.policy).Statement :
        join(" ", statement.Resource) => join(" ", statement.Action)
      }
      } == {
      api      = { "arn:photos arn:private" = "s3:ListBucket", "arn:photos/* arn:private/*" = "s3:GetObject s3:PutObject s3:DeleteObject" }
      worker   = { "arn:photos arn:private" = "s3:ListBucket", "arn:photos/* arn:private/*" = "s3:GetObject s3:PutObject s3:DeleteObject" }
      operator = { "arn:photos arn:private" = "s3:ListBucket", "arn:photos/* arn:private/*" = "s3:GetObject s3:PutObject" }
    }
    error_message = "Unexpected rights to the photos."
  }

  assert {
    condition     = toset(keys(aws_iam_role.program)) == toset(["api", "worker", "operator"])
    error_message = "The storefront, the admin and the migration need no rights in AWS."
  }
}

run "only_the_worker_sends_emails_and_only_from_the_shops_address" {
  command = apply

  assert {
    condition     = aws_iam_role_policy.email.role == aws_iam_role.program["worker"].id
    error_message = "Only the worker sends emails."
  }

  assert {
    condition = jsondecode(aws_iam_role_policy.email.policy).Statement == [{
      Effect    = "Allow"
      Action    = ["ses:SendEmail"]
      Resource  = ["arn:aws:ses:eu-central-1:123456789012:identity/*", "arn:emails"]
      Condition = { StringEquals = { "ses:FromAddress" = "no-reply@shop.example" } }
    }]
    error_message = "Nothing but sending, and only from EMAIL_FROM."
  }
}

run "roles_are_for_tasks_of_this_account" {
  command = apply

  assert {
    condition = alltrue([
      for role in concat(values(aws_iam_role.start), values(aws_iam_role.program)) :
      one(jsondecode(role.assume_role_policy).Statement).Principal == { Service = "ecs-tasks.amazonaws.com" } &&
      one(jsondecode(role.assume_role_policy).Statement).Condition == {
        StringEquals = { "aws:SourceAccount" = "123456789012" }
        ArnLike      = { "aws:SourceArn" = "arn:aws:ecs:eu-central-1:123456789012:*" }
      }
    ])
    error_message = "Only ECS tasks of this account may use the roles."
  }
}

run "keeps_logs_for_thirty_days" {
  command = apply

  assert {
    condition = { for service, group in aws_cloudwatch_log_group.service : group.name => group.retention_in_days } == {
      "/shop-test/api"        = 30
      "/shop-test/worker"     = 30
      "/shop-test/storefront" = 30
      "/shop-test/admin"      = 30
      "/shop-test/migration"  = 30
      "/shop-test/operator"   = 30
    }
    error_message = "Every service needs its own log, kept for 30 days."
  }
}

run "refuses_to_start_without_a_needed_secret" {
  command = plan

  variables {
    secret_arns = { database-app = "arn:database-app", redis = "arn:redis" }
  }

  expect_failures = [var.secret_arns]
}

run "each_program_gets_its_settings" {
  command = apply

  # Exactly these names: apps/api/src/config/config.ts and the sites' config.ts know what they mean.
  assert {
    condition = { for setting in one(jsondecode(aws_ecs_task_definition.service["api"].container_definitions)).environment : setting.name => setting.value } == merge(
      var.api_settings,
      {
        SHOP_ENV               = "staging"
        SENTRY_DSN             = "https://key@errors.shop.example/1"
        S3_BUCKET              = "photos"
        S3_PRIVATE_BUCKET      = "private"
        S3_REGION              = "eu-central-1"
        ASSETS_BASE_URL        = "https://images.shop.example"
        STOREFRONT_URL         = "https://shop.example"
        PUBLIC_API_URL         = "https://api.shop.example"
        EMAIL_SENDER           = "ses"
        SES_REGION             = "eu-central-1"
        SES_CONFIGURATION_SET  = "emails"
        TRUST_PROXY            = "10.0.0.0/24,10.0.1.0/24"
        CARD_PAYMENT_PROVIDERS = "monobank" # the only one with a secret here
      },
    )
    error_message = "Unexpected settings of the API."
  }

  assert {
    condition = (
      one(jsondecode(aws_ecs_task_definition.service["worker"].container_definitions)).environment ==
      one(jsondecode(aws_ecs_task_definition.service["api"].container_definitions)).environment
    )
    error_message = "The worker needs the API's settings."
  }

  assert {
    condition = {
      for app in ["storefront", "admin"] : app => {
        for setting in one(jsondecode(aws_ecs_task_definition.service[app].container_definitions)).environment : setting.name => setting.value
      }
      } == {
      storefront = {
        API_URL         = "http://internal"
        ASSETS_BASE_URL = "https://images.shop.example"
        HOSTNAME        = "0.0.0.0"
        STOREFRONT_URL  = "https://shop.example"
        SENTRY_DSN      = "https://key@errors.shop.example/1"
      }
      admin = {
        API_URL          = "http://internal"
        ASSETS_BASE_URL  = "https://images.shop.example"
        HOSTNAME         = "0.0.0.0"
        SENTRY_DSN       = "https://key@errors.shop.example/1"
        IMAGE_UPLOAD_URL = "https://upload.example"
      }
    }
    error_message = "Unexpected settings of the sites."
  }
}

run "secrets_are_named_never_shown" {
  command = apply

  assert {
    condition = {
      for service, definition in aws_ecs_task_definition.service : service => {
        for secret in one(jsondecode(definition.container_definitions)).secrets : secret.name => secret.valueFrom
      }
      } == {
      api = {
        DATABASE_URL         = "arn:database-app:DATABASE_URL::"
        REDIS_URL            = "arn:redis:REDIS_URL::"
        ORDER_TOKEN_KEY      = "arn:encryption-keys:ORDER_TOKEN_KEY::"
        SECOND_FACTOR_KEY    = "arn:encryption-keys:SECOND_FACTOR_KEY::"
        MONOBANK_TOKEN       = "arn:monobank:MONOBANK_TOKEN::"
        NOVA_POSHTA_API_KEY  = "arn:nova-poshta:NOVA_POSHTA_API_KEY::"
        CHECKBOX_LICENSE_KEY = "arn:checkbox:CHECKBOX_LICENSE_KEY::"
        CHECKBOX_CASHIER_PIN = "arn:checkbox:CHECKBOX_CASHIER_PIN::"
        ANTHROPIC_API_KEY    = "arn:anthropic:ANTHROPIC_API_KEY::"
      }
      worker = {
        DATABASE_URL              = "arn:database-app:DATABASE_URL::"
        REDIS_URL                 = "arn:redis:REDIS_URL::"
        ORDER_TOKEN_KEY           = "arn:encryption-keys:ORDER_TOKEN_KEY::"
        SECOND_FACTOR_KEY         = "arn:encryption-keys:SECOND_FACTOR_KEY::"
        MONOBANK_TOKEN            = "arn:monobank:MONOBANK_TOKEN::"
        NOVA_POSHTA_API_KEY       = "arn:nova-poshta:NOVA_POSHTA_API_KEY::"
        CHECKBOX_LICENSE_KEY      = "arn:checkbox:CHECKBOX_LICENSE_KEY::"
        CHECKBOX_CASHIER_PIN      = "arn:checkbox:CHECKBOX_CASHIER_PIN::"
        STOREFRONT_REFRESH_SECRET = "arn:storefront-refresh:STOREFRONT_REFRESH_SECRET::"
      }
      storefront = {
        STOREFRONT_REFRESH_SECRET = "arn:storefront-refresh:STOREFRONT_REFRESH_SECRET::"
      }
      admin = {}
      migration = {
        DATABASE_URL     = "arn:database-owner:DATABASE_URL::"
        APP_DATABASE_URL = "arn:database-app:DATABASE_URL::"
      }
      operator = {
        DATABASE_URL         = "arn:database-app:DATABASE_URL::"
        REDIS_URL            = "arn:redis:REDIS_URL::"
        ORDER_TOKEN_KEY      = "arn:encryption-keys:ORDER_TOKEN_KEY::"
        SECOND_FACTOR_KEY    = "arn:encryption-keys:SECOND_FACTOR_KEY::"
        MONOBANK_TOKEN       = "arn:monobank:MONOBANK_TOKEN::"
        NOVA_POSHTA_API_KEY  = "arn:nova-poshta:NOVA_POSHTA_API_KEY::"
        CHECKBOX_LICENSE_KEY = "arn:checkbox:CHECKBOX_LICENSE_KEY::"
        CHECKBOX_CASHIER_PIN = "arn:checkbox:CHECKBOX_CASHIER_PIN::"
      }
    }
    error_message = "Unexpected secrets."
  }
}

run "keeps_a_deleted_refresh_key_only_where_the_environment_stays" {
  command = plan

  assert {
    condition     = aws_secretsmanager_secret.refresh.recovery_window_in_days == 30
    error_message = "A deleted secret must be recoverable for 30 days."
  }
}

run "a_disposable_environment_can_be_made_again_at_once" {
  command = plan

  variables {
    disposable = true
  }

  assert {
    condition     = aws_secretsmanager_secret.refresh.recovery_window_in_days == 0
    error_message = "The name would stay reserved for 30 days."
  }
}

run "programs_are_locked_down" {
  command = apply

  assert {
    condition = {
      for name, definition in aws_ecs_task_definition.service : name => (
        one(jsondecode(definition.container_definitions)).readonlyRootFilesystem &&
        try(one(jsondecode(definition.container_definitions)).linuxParameters.capabilities.drop == ["ALL"], false)
      )
    } == { api = true, worker = true, storefront = true, admin = true, migration = true, operator = false }
    error_message = "Only the owner's terminal may write to its disk."
  }

  assert {
    condition = alltrue([
      for service in aws_ecs_service.this :
      !service.enable_execute_command && !service.network_configuration[0].assign_public_ip &&
      toset(service.network_configuration[0].security_groups) == toset(["sg-${service.name}"])
    ])
    error_message = "No terminal, no public address, and each service in its own security group."
  }

  assert {
    condition     = { for service, definition in aws_ecs_task_definition.service : service => definition.task_role_arn != null } == { api = true, worker = true, storefront = false, admin = false, migration = false, operator = true }
    error_message = "Only the API, the worker and the terminal have rights in AWS."
  }
}

run "starts_and_stops_safely" {
  command = apply

  assert {
    condition     = { for service, definition in aws_ecs_task_definition.service : service => one(jsondecode(definition.container_definitions)).stopTimeout } == { api = 30, worker = 120, storefront = 30, admin = 30, migration = 120, operator = 30 }
    error_message = "The worker needs 120 seconds to finish its jobs."
  }

  assert {
    condition     = alltrue([for service in aws_ecs_service.this : service.desired_count == 0])
    error_message = "Nothing may start before the first release has made the database's tables."
  }

  assert {
    condition     = { for name, service in aws_ecs_service.this : name => service.tags.Copies } == { api = "2", worker = "1", storefront = "2", admin = "2" }
    error_message = "The release reads from the tag how many copies to start."
  }

  assert {
    condition = {
      for name, service in aws_ecs_service.this :
      name => "${service.deployment_minimum_healthy_percent}-${service.deployment_maximum_percent}"
    } == { api = "100-200", worker = "0-100", storefront = "100-200", admin = "100-200" }
    error_message = "The shop stays open during a release, and two workers never run at once."
  }

  assert {
    condition     = alltrue([for name, service in aws_ecs_service.this : service.deployment_circuit_breaker[0].enable && service.deployment_circuit_breaker[0].rollback == (name != "worker")])
    error_message = "A version that does not start must be taken back."
  }
}

run "load_balancers_reach_the_right_program" {
  command = apply

  assert {
    condition = {
      for name, service in aws_ecs_service.this :
      name => toset([for entry in service.load_balancer : "${entry.target_group_arn} ${entry.container_name} ${entry.container_port}"])
      } == {
      api        = toset(["arn:aws:elasticloadbalancing:eu-central-1:123456789012:targetgroup/webhooks api 3000", "arn:aws:elasticloadbalancing:eu-central-1:123456789012:targetgroup/internal api 3000"])
      worker     = toset([])
      storefront = toset(["arn:aws:elasticloadbalancing:eu-central-1:123456789012:targetgroup/storefront storefront 3000"])
      admin      = toset(["arn:aws:elasticloadbalancing:eu-central-1:123456789012:targetgroup/admin admin 3000"])
    }
    error_message = "Unexpected targets."
  }
}

run "refuses_a_key_among_the_settings" {
  command = plan

  variables {
    api_settings = {
      NOVA_POSHTA_SENDER_REF         = "sender"
      NOVA_POSHTA_SENDER_CONTACT_REF = "contact"
      NOVA_POSHTA_SENDER_CITY_REF    = "city"
      NOVA_POSHTA_SENDER_ADDRESS_REF = "branch"
      NOVA_POSHTA_SENDER_PHONE       = "+380500000000"
      CHECKBOX_TAX_CODES             = ""
      CHECKBOX_COD_RECEIPTS          = "false"
      EMAIL_FROM                     = "no-reply@shop.example"
      SUPPORT_EMAIL                  = "support@shop.example"
      STAFF_ALERT_EMAIL              = "staff@shop.example"
      MONOBANK_TOKEN                 = "x"
    }
  }

  expect_failures = [var.api_settings]
}

run "refuses_a_requests_repository_without_its_secret" {
  command = plan

  variables {
    requests_repository = "owner/name"
  }

  expect_failures = [var.requests_repository]
}

run "refuses_a_missing_setting" {
  command = plan

  variables {
    api_settings = {
      NOVA_POSHTA_SENDER_REF         = "sender"
      NOVA_POSHTA_SENDER_CONTACT_REF = "contact"
      NOVA_POSHTA_SENDER_CITY_REF    = "city"
      NOVA_POSHTA_SENDER_ADDRESS_REF = "branch"
      NOVA_POSHTA_SENDER_PHONE       = "+380500000000"
      CHECKBOX_TAX_CODES             = ""
      CHECKBOX_COD_RECEIPTS          = "false"
      EMAIL_FROM                     = "no-reply@shop.example"
      STAFF_ALERT_EMAIL              = "staff@shop.example"
    }
  }

  expect_failures = [var.api_settings]
}

run "only_the_operator_task_has_a_terminal" {
  command = apply

  assert {
    condition     = aws_iam_role_policy.terminal.role == aws_iam_role.program["operator"].id && toset(keys(aws_ecs_service.this)) == toset(["api", "worker", "storefront", "admin"])
    error_message = "The terminal belongs to a task of its own, which no service keeps running."
  }

  assert {
    condition     = one(jsondecode(aws_ecs_task_definition.service["operator"].container_definitions)).command == ["sleep", "3600"]
    error_message = "The terminal must end by itself after an hour."
  }

  assert {
    condition     = !one(jsondecode(aws_ecs_task_definition.service["operator"].container_definitions)).readonlyRootFilesystem
    error_message = "AWS's agent for terminals needs a writable disk."
  }

  assert {
    condition     = one(one(aws_ecs_cluster.this.configuration).execute_command_configuration).logging == "NONE"
    error_message = "What the owner sees can be customers' data and must not be recorded."
  }

  assert {
    condition     = output.operator_network == "awsvpcConfiguration={subnets=[subnet-a,subnet-b],securityGroups=[sg-worker],assignPublicIp=DISABLED}"
    error_message = "The terminal must be reachable by nobody."
  }
}

run "one_off_tasks_are_not_restarted_by_a_health_check" {
  command = apply

  assert {
    condition = {
      for name, definition in aws_ecs_task_definition.service :
      name => can(one(jsondecode(definition.container_definitions)).healthCheck.command)
    } == { api = true, worker = true, storefront = true, admin = true, migration = false, operator = false }
    error_message = "Only the services answer a health check; a migration would be killed halfway."
  }
}

run "the_release_finds_the_migrations_network" {
  command = plan

  assert {
    condition     = aws_ecs_cluster.this.tags["MigrationSecurityGroup"] == "sg-migration"
    error_message = "Only the migration's own security group reaches the database without being the API or the worker."
  }
}
