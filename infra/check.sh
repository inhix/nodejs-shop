#!/bin/sh
# init, validate and test for every Terraform folder, without AWS: a mock provider stands in.
# Runs inside the Terraform image, in CI and locally (infra/README.md). A new folder is picked up
# by itself, and fails here until its .terraform.lock.hcl is committed.
set -eu

# The AWS provider is about 700 MB: download it once, not once per folder.
export TF_PLUGIN_CACHE_DIR=/tmp/terraform-providers
mkdir -p "$TF_PLUGIN_CACHE_DIR"

cd "$(dirname "$0")"

for dir in */ modules/*/; do
  dir=${dir%/}
  [ "$dir" = modules ] && continue
  echo "== infra/$dir"
  terraform -chdir="$dir" init -backend=false -input=false -lockfile=readonly
  terraform -chdir="$dir" validate
  terraform -chdir="$dir" test
done
