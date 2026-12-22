#!/bin/sh
# Container main process: make sure the per-project virtual environment exists, signal readiness, then idle.
# Commands run through `docker exec`; this process only keeps the container alive (docker --init reaps zombies).
set -u
ready=/tmp/.aimo-ready
rm -f "$ready"
venv=/project/.venv
if [ -d /project ] && [ -w /project ]; then
  if ! "$venv/bin/python" -c 'import sys' >/dev/null 2>&1; then
    # Missing or broken (e.g. the image's Python changed): (re)create in place; installed files are kept.
    python3 -m venv "$venv" >/tmp/.aimo-venv.log 2>&1 || echo "aimo-sandbox: venv creation failed, see /tmp/.aimo-venv.log" >&2
  fi
else
  echo "aimo-sandbox: /project is not writable by $(id -u)" >&2
fi
: > "$ready"
exec sleep infinity
