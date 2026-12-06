# Cost guards from day one (PROJECT_BRIEF, section 7). Both are free.

resource "aws_budgets_budget" "monthly" {
  name         = "${var.project_name}-monthly"
  budget_type  = "COST"
  limit_amount = tostring(var.monthly_budget_usd)
  limit_unit   = "USD"
  time_unit    = "MONTHLY"

  dynamic "notification" {
    for_each = [
      { type = "ACTUAL", threshold = 50 },
      { type = "ACTUAL", threshold = 80 },
      { type = "ACTUAL", threshold = 100 },
      { type = "FORECASTED", threshold = 100 },
    ]

    content {
      comparison_operator        = "GREATER_THAN"
      notification_type          = notification.value.type
      threshold                  = notification.value.threshold
      threshold_type             = "PERCENTAGE"
      subscriber_email_addresses = var.alert_emails
    }
  }
}

# Catches unusual spend per AWS service (e.g. a forgotten NAT gateway) before the budget does.
# AWS allows one services monitor per account, and accounts that have used Cost Explorer
# usually have its default one already: then pass its ARN and only the subscription is
# created (#120). Otherwise this stack creates the monitor.
resource "aws_ce_anomaly_monitor" "services" {
  count = var.services_monitor_arn == null ? 1 : 0

  name              = "${var.project_name}-services"
  monitor_type      = "DIMENSIONAL"
  monitor_dimension = "SERVICE"
}

locals {
  services_monitor_arn = coalesce(var.services_monitor_arn, one(aws_ce_anomaly_monitor.services[*].arn))
}

resource "aws_ce_anomaly_subscription" "email" {
  name             = "${var.project_name}-anomalies"
  frequency        = "DAILY" # email subscribers need DAILY or WEEKLY
  monitor_arn_list = [local.services_monitor_arn]

  dynamic "subscriber" {
    for_each = var.alert_emails

    content {
      type    = "EMAIL"
      address = subscriber.value
    }
  }

  threshold_expression {
    dimension {
      key           = "ANOMALY_TOTAL_IMPACT_ABSOLUTE"
      match_options = ["GREATER_THAN_OR_EQUAL"]
      values        = [tostring(var.anomaly_alert_threshold_usd)]
    }
  }
}
