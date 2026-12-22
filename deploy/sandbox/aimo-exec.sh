#!/bin/sh
# aimo-exec <token> <argv...>
# Runs argv in a new session and records this wrapper's pid under /tmp/.aimo-exec/<token>, so aimo-kill can kill the
# whole command tree without stopping the container. Under `docker exec` the wrapper is already a process-group
# leader, so setsid(1) forks; -w waits for the command and returns its exit status.
d=/tmp/.aimo-exec
mkdir -p "$d" 2>/dev/null
tok=$1; shift
# Drop records of finished commands so the directory stays small.
for f in "$d"/*; do
  [ -f "$f" ] || continue
  p=$(cat "$f" 2>/dev/null)
  [ -n "$p" ] && [ -d "/proc/$p" ] || rm -f "$f"
done
echo $$ > "$d/$tok"
exec setsid -w "$@"
