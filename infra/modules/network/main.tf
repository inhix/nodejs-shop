# The network of one environment (ADR 0041): public subnets for the load balancer and the NAT
# gateway, application subnets for the tasks, data subnets without any way to the internet.

locals {
  zone_index = { for index, zone in var.zones : zone => index }

  # Cut from the /16: public x.x.0-2.0/24, data x.x.8-10.0/24, application x.x.16-48.0/20.
  # The application subnets are the big ones: every task takes an address of its own.
  public_cidrs      = { for zone, index in local.zone_index : zone => cidrsubnet(var.cidr_block, 8, index) }
  data_cidrs        = { for zone, index in local.zone_index : zone => cidrsubnet(var.cidr_block, 8, 8 + index) }
  application_cidrs = { for zone, index in local.zone_index : zone => cidrsubnet(var.cidr_block, 4, 1 + index) }

  nat_zones = var.nat_gateway_per_zone ? var.zones : [var.zones[0]]
}

resource "aws_vpc" "this" {
  cidr_block           = var.cidr_block
  enable_dns_support   = true
  enable_dns_hostnames = true

  tags = { Name = var.name }
}

# AWS puts a resource without a security group into the default one. Without rules it lets
# nothing in or out, so a forgotten group is noticed instead of being open.
resource "aws_default_security_group" "this" {
  vpc_id = aws_vpc.this.id

  tags = { Name = "${var.name}-default-unused" }
}

resource "aws_subnet" "public" {
  for_each = local.public_cidrs

  vpc_id                  = aws_vpc.this.id
  availability_zone       = each.key
  cidr_block              = each.value
  map_public_ip_on_launch = false # the load balancer and the NAT gateway bring their own

  tags = { Name = "${var.name}-public-${each.key}" }
}

resource "aws_subnet" "application" {
  for_each = local.application_cidrs

  vpc_id            = aws_vpc.this.id
  availability_zone = each.key
  cidr_block        = each.value

  tags = { Name = "${var.name}-application-${each.key}" }
}

resource "aws_subnet" "data" {
  for_each = local.data_cidrs

  vpc_id            = aws_vpc.this.id
  availability_zone = each.key
  cidr_block        = each.value

  tags = { Name = "${var.name}-data-${each.key}" }
}

# --- Ways to the internet ---

resource "aws_internet_gateway" "this" {
  vpc_id = aws_vpc.this.id

  tags = { Name = var.name }
}

resource "aws_eip" "nat" {
  for_each = toset(local.nat_zones)

  domain = "vpc"

  tags = { Name = "${var.name}-nat-${each.key}" }
}

resource "aws_nat_gateway" "this" {
  for_each = toset(local.nat_zones)

  allocation_id = aws_eip.nat[each.key].id
  subnet_id     = aws_subnet.public[each.key].id

  tags = { Name = "${var.name}-${each.key}" }

  depends_on = [aws_internet_gateway.this]
}

resource "aws_route_table" "public" {
  vpc_id = aws_vpc.this.id

  tags = { Name = "${var.name}-public" }
}

resource "aws_route" "public_internet" {
  route_table_id         = aws_route_table.public.id
  destination_cidr_block = "0.0.0.0/0"
  gateway_id             = aws_internet_gateway.this.id
}

resource "aws_route_table_association" "public" {
  for_each = aws_subnet.public

  subnet_id      = each.value.id
  route_table_id = aws_route_table.public.id
}

# One table per zone, so that each zone can have its own NAT gateway.
resource "aws_route_table" "application" {
  for_each = local.zone_index

  vpc_id = aws_vpc.this.id

  tags = { Name = "${var.name}-application-${each.key}" }
}

resource "aws_route" "application_internet" {
  for_each = local.zone_index

  route_table_id         = aws_route_table.application[each.key].id
  destination_cidr_block = "0.0.0.0/0"
  nat_gateway_id         = aws_nat_gateway.this[var.nat_gateway_per_zone ? each.key : var.zones[0]].id
}

resource "aws_route_table_association" "application" {
  for_each = local.zone_index

  subnet_id      = aws_subnet.application[each.key].id
  route_table_id = aws_route_table.application[each.key].id
}

# Explicitly no routes: the database and Redis talk only inside the VPC, and Terraform removes a
# route somebody adds by hand.
resource "aws_route_table" "data" {
  vpc_id = aws_vpc.this.id
  route  = []

  tags = { Name = "${var.name}-data" }
}

resource "aws_route_table_association" "data" {
  for_each = aws_subnet.data

  subnet_id      = each.value.id
  route_table_id = aws_route_table.data.id
}

# Free, and keeps S3 traffic (product images, image layers from ECR) off the NAT gateway.
data "aws_region" "current" {}

resource "aws_vpc_endpoint" "s3" {
  vpc_id            = aws_vpc.this.id
  service_name      = "com.amazonaws.${data.aws_region.current.region}.s3"
  vpc_endpoint_type = "Gateway"
  route_table_ids   = [for table in aws_route_table.application : table.id]

  tags = { Name = "${var.name}-s3" }
}
