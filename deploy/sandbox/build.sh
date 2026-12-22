#!/bin/sh
# Builds aimo-sandbox:<VERSION>. Usage: deploy/sandbox/build.sh [--print-tag]
# The tag printed on the last line is what a release records (and what AIMO_SANDBOX_IMAGE / the manager default use).
set -eu
here=$(cd "$(dirname "$0")" && pwd)
version=$(tr -d ' \n' < "$here/VERSION")
openspec_version=$(tr -d ' \n' < "$here/OPENSPEC_VERSION")
tag="aimo-sandbox:$version"
if [ "${1:-}" = "--print-tag" ]; then echo "$tag"; exit 0; fi
# The manager's built-in default must reference the same version.
if ! grep -q "DEFAULT_SANDBOX_IMAGE = 'aimo-sandbox:$version'" "$here/../../apps/cloud/src/sandbox/config.ts"; then
  echo "build.sh: apps/cloud/src/sandbox/config.ts DEFAULT_SANDBOX_IMAGE does not match VERSION $version" >&2
  exit 1
fi
docker build --pull \
  --build-arg "SANDBOX_VERSION=$version" \
  --build-arg "OPENSPEC_VERSION=$openspec_version" \
  -t "$tag" "$here"
docker image inspect "$tag" --format 'built {{.RepoTags}} {{.Id}} size={{.Size}}'
echo "$tag"
