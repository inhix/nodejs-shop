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
