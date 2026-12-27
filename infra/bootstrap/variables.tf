variable "project_name" {
  description = "Prefix for resource names."
  type        = string
  default     = "nodejs-shop"

  validation {
    condition     = can(regex("^[a-z0-9-]{3,30}$", var.project_name))
    error_message = "Use 3-30 lowercase letters, digits or hyphens (it becomes part of an S3 bucket name)."
  }
}

variable "aws_region" {
  description = "Region for regional resources. Budgets, IAM and Cost Explorer are global."
  type        = string
  default     = "eu-central-1"

  # The state bucket is created here, and the S3 backend in versions.tf names its region
  # literally (backends cannot use variables). Elsewhere, migrating state to it would fail.
  validation {
    condition     = var.aws_region == "eu-central-1"
    error_message = "aws_region must match the backend region in versions.tf (eu-central-1); change both together."
  }
}

variable "github_repository" {
  description = "Whose workflows may assume the plan role: owner@id/name@id, as GitHub names it when it signs in (gh api repos/OWNER/NAME/actions/oidc/customization/sub)."
  type        = string
  default     = "inhix@80061057/nodejs-shop@1468941740"

  validation {
    condition     = can(regex("^[A-Za-z0-9-]+@[0-9]+/[A-Za-z0-9_.-]+@[0-9]+$", var.github_repository))
    error_message = "Use owner@id/name@id."
  }
}

variable "monthly_budget_usd" {
  description = "Monthly cost budget in USD. Alerts at 50%, 80% and 100% of actual spend and 100% of forecast."
  type        = number
  default     = 20

  validation {
    condition     = var.monthly_budget_usd > 0
    error_message = "The budget must be greater than zero."
  }
}

variable "anomaly_alert_threshold_usd" {
  description = "Cost Anomaly Detection alerts when an anomaly's total impact reaches this many USD."
  type        = number
  default     = 5
}

variable "services_monitor_arn" {
  description = "ARN of an existing AWS services cost anomaly monitor (Cost Explorer creates one by default). Null: this stack creates it."
  type        = string
  default     = null

  validation {
    condition     = var.services_monitor_arn == null || can(regex("^arn:aws:ce::[0-9]{12}:anomalymonitor/", var.services_monitor_arn))
    error_message = "Use the monitor's ARN from Cost Management > Cost Anomaly Detection > Cost monitors."
  }
}

variable "alert_emails" {
  description = "Addresses for budget and cost anomaly alerts. Set in terraform.tfvars, which is not committed."
  type        = list(string)

  validation {
    condition     = length(var.alert_emails) > 0 && alltrue([for email in var.alert_emails : can(regex("^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$", email))])
    error_message = "Provide at least one valid email address."
  }
}

variable "state_noncurrent_version_days" {
  description = "Days to keep old versions of state files before they expire."
  type        = number
  default     = 90
}
