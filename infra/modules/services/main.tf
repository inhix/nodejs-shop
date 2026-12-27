# The shop's four programs on ECS (ADR 0040), and two tasks that run only when needed. Their settings
# are in settings.tf, their rights in roles.tf.

locals {
  # The secrets of each program: of the database's two users always the limited one. The API and the
  # worker check the same settings at start, so both need the providers' keys; only the API talks to
  # the staff's helper and to GitHub.
  worker_secrets = ["database-app", "redis", "encryption-keys", "monobank", "liqpay", "nova-poshta", "checkbox"]
  services = {
    api = {
      image         = "api"
      command       = ["node", "dist/main.js"]
      secrets       = concat(local.worker_secrets, ["anthropic", "github-requests"])
      cpu           = 512
      memory        = 1024
      copies        = var.copies
      stop_timeout  = 30
      target_groups = ["api-webhooks", "api-internal"]
    }
    worker = {
      image         = "api"
      command       = ["node", "dist/worker.js"]
      secrets       = concat(local.worker_secrets, ["storefront-refresh"])
      cpu           = 512
      memory        = 1024
      copies        = 1   # ADR 0040
      stop_timeout  = 120 # to finish running jobs; the most Fargate allows
      target_groups = []
    }
    storefront = {
      image         = "storefront"
      command       = ["node", "apps/storefront/server.js"]
      secrets       = ["storefront-refresh"]
      cpu           = 512
      memory        = 1024
      copies        = var.copies
      stop_timeout  = 30
      target_groups = ["storefront"]
    }
    admin = {
      image         = "admin"
      command       = ["node", "apps/admin/server.js"]
      secrets       = []
      cpu           = 256
      memory        = 512
      copies        = var.copies
      stop_timeout  = 30
      target_groups = ["admin"]
    }
  }

  # Tasks that run once and end. Both use the API's image, which has the commands.
  one_off = {
    # The release starts it (ADR 0042). `node dist/database/setup-app-user.js` instead of the command
    # makes the database's limited user. The only task that knows the database's owner.
    migration = {
      image        = "api"
      command      = ["node", "dist/database/migrate.js"]
      secrets      = ["database-owner", "database-app"]
      cpu          = 256
      memory       = 512
      stop_timeout = 120
    }
    # The owner starts it to use a terminal, e.g. for create-admin (docs/runbooks/staging.md). It ends
    # by itself after an hour.
    operator = {
      image        = "api"
      command      = ["sleep", "3600"]
      secrets      = local.worker_secrets
      cpu          = 512
      memory       = 1024
      stop_timeout = 30
    }
  }

  tasks = merge(local.services, local.one_off)

  # A provider the environment does not use has no secret.
  secret_arns = {
    for service, needs in local.tasks :
    service => [for name in needs.secrets : local.secrets[name] if contains(keys(local.secrets), name)]
  }
}

resource "aws_ecs_cluster" "this" {
  name = var.name

  # The release reads it here: it starts the migration, and cannot read Terraform's state.
  tags = { MigrationSecurityGroup = var.security_group_ids["migration"] }

  # About 0.30 USD per value and month. Step 8i decides which numbers are worth it.
  setting {
    name  = "containerInsights"
    value = "disabled"
  }

  # What the owner sees in a terminal can be customers' data, so it is not recorded. CloudTrail keeps
  # who opened one and when.
  configuration {
    execute_command_configuration {
      logging = "NONE"
    }
  }
}

resource "aws_cloudwatch_log_group" "service" {
  for_each = local.tasks

  name              = "/${var.name}/${each.key}"
  retention_in_days = var.log_retention_days
}

# Each release registers a new version with its own image (ADR 0042), made from the newest one here.
resource "aws_ecs_task_definition" "service" {
  for_each = local.tasks

  family                   = "${var.name}-${each.key}"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = each.value.cpu
  memory                   = each.value.memory
  execution_role_arn       = aws_iam_role.start[each.key].arn
  task_role_arn            = try(aws_iam_role.program[each.key].arn, null)

  runtime_platform {
    operating_system_family = "LINUX"
    cpu_architecture        = "ARM64"
  }

  container_definitions = jsonencode([merge(
    {
      name        = each.key
      image       = "${var.repositories[each.value.image].url}:set-by-the-release"
      command     = each.value.command
      essential   = true
      stopTimeout = each.value.stop_timeout

      environment = [for name, value in local.environment[each.key] : { name = name, value = value }]
      secrets     = [for name, from in local.secret_settings[each.key] : { name = name, valueFrom = from }]

      # Someone who breaks in can leave nothing on the disk and gets no special rights. The programs
      # write nowhere, not even to /tmp; CI starts the images the same way. A terminal does not work
      # without a disk: AWS's agent for it writes there.
      readonlyRootFilesystem = each.key != "operator"
      linuxParameters = merge(
        { initProcessEnabled = each.key == "operator" }, # ends what a closed terminal leaves running
        { for name, value in { capabilities = { drop = ["ALL"] } } : name => value if each.key != "operator" },
      )

      logConfiguration = {
        logDriver = "awslogs"
        options = {
          awslogs-group         = aws_cloudwatch_log_group.service[each.key].name
          awslogs-region        = data.aws_region.current.region
          awslogs-stream-prefix = each.key
          # If the log service fails, lines are lost; otherwise the shop would stop and wait for it.
          mode            = "non-blocking"
          max-buffer-size = "10m"
        }
      }
    },
    # ECS ignores the image's own HEALTHCHECK, so this repeats it.
    { for name, value in {
      portMappings = [{ containerPort = 3000, protocol = "tcp" }]
      healthCheck = {
        command = [
          "CMD", "node", "-e",
          "fetch('http://127.0.0.1:3000/health/live').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))",
        ]
        interval    = 10
        timeout     = 5
        retries     = 3
        startPeriod = 60
      }
    } : name => value if contains(keys(local.services), each.key) },
  )])
}

resource "aws_ecs_service" "this" {
  for_each = local.services

  name            = each.key
  cluster         = aws_ecs_cluster.this.id
  task_definition = aws_ecs_task_definition.service[each.key].arn
  launch_type     = "FARGATE"

  # Nothing runs until the first release, which brings the images and the database's tables. It reads
  # from the tag how many copies to start.
  desired_count  = 0
  tags           = { Copies = each.value.copies }
  propagate_tags = "SERVICE"

  # Nobody gets a terminal inside a running service.
  enable_execute_command = false

  # A new copy must be healthy before an old one stops. The worker is the other way round: two
  # versions of it must never run at once (ADR 0042).
  deployment_minimum_healthy_percent = each.key == "worker" ? 0 : 100
  deployment_maximum_percent         = each.key == "worker" ? 100 : 200
  availability_zone_rebalancing      = each.key == "worker" ? "DISABLED" : "ENABLED"

  # New copies that do not become healthy: back to the version before. Not the worker: beside a newer
  # API, an old one would mark events it does not know as sent. Without a worker they wait.
  deployment_circuit_breaker {
    enable   = true
    rollback = each.key != "worker"
  }

  network_configuration {
    subnets          = var.subnet_ids
    security_groups  = [var.security_group_ids[each.key]]
    assign_public_ip = false
  }

  dynamic "load_balancer" {
    for_each = each.value.target_groups
    content {
      target_group_arn = var.target_group_arns[load_balancer.value]
      container_name   = each.key
      container_port   = 3000
    }
  }

  health_check_grace_period_seconds = length(each.value.target_groups) > 0 ? 60 : null

  lifecycle {
    ignore_changes = [task_definition, desired_count] # the release's
  }
}
