#!/usr/bin/env bash
# Bounded verification on the shared Linux development controller.
set -euo pipefail
if [ "$#" -eq 0 ]; then
  printf '%s\n' 'Usage: bash scripts/verify-workbench.sh <command> [args...]' >&2
  exit 64
fi
AIMO_VERIFY_ROOT=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
cd -- "$AIMO_VERIFY_ROOT"
mkdir -p .aimo-build
exec 9>.aimo-build/verification.lock
if ! flock -n 9; then
  printf '%s\n' 'Another workbench verification owns the shared test slot; no command started.' >&2
  exit 75
fi
export NODE_OPTIONS='--max-old-space-size=384'
printf '%s\n' 'Verification limits: one slot, 768 MiB total RAM, no swap, 75% of one CPU, 180 second timeout.'
# A system scope needs manager authorization on the Oracle controller. Elevate
# only scope creation; the build/test command keeps the invoking user's identity
# and environment, and sudo never opens an interactive password prompt.
AIMO_VERIFY_MANAGER=(systemd-run)
AIMO_VERIFY_IDENTITY=()
if [ "$EUID" -ne 0 ]; then
  AIMO_VERIFY_MANAGER=(sudo -n --preserve-env systemd-run)
  AIMO_VERIFY_IDENTITY=(runuser --preserve-environment -u "$(id -un)" --)
fi
"${AIMO_VERIFY_MANAGER[@]}" --scope --quiet --unit="aimo-workbench-check-$$" \
  --property=MemoryMax=768M --property=MemorySwapMax=0 \
  --property=OOMPolicy=kill --property=CPUQuota=75% \
  "${AIMO_VERIFY_IDENTITY[@]}" timeout --signal=TERM --kill-after=10s 180s "$@"
