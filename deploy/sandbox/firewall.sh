#!/bin/sh
# AiMo sandbox network + host firewall. Idempotent; run as root (the systemd unit runs it after docker starts).
#
# - Creates the docker bridge network `aimo-sbx` with the fixed bridge interface `aimo-sbx0` and inter-container
#   traffic disabled (same options the cloud sandbox manager uses when it has to create the network itself).
# - FORWARD (DOCKER-USER): packets entering from aimo-sbx0 jump to chain AIMO-SBX, which drops loopback, private,
#   CGNAT/tailnet, link-local/metadata and the host's own addresses; everything else (public internet) passes on to
#   Docker's normal rules.
# - INPUT: packets entering from aimo-sbx0 jump to chain AIMO-SBX-IN, which drops everything, so the host itself
#   (AiMo cloud API, hermes, openviking, sshd, ...) is unreachable from sandboxes. DNS keeps working because docker's
#   embedded resolver (127.0.0.11) answers inside the container namespace and forwards from the host side.
# - raw PREROUTING: packets entering from aimo-sbx0 jump to chain AIMO-SBX-PRE, which drops the same ranges plus any
#   destination the kernel considers local (addrtype LOCAL, i.e. every host address, including ones added later).
#   This layer runs before routing and before any filter chain, so it cannot be bypassed by ACCEPT rules that other
#   software places ahead of DOCKER-USER (on India, tailscale's ts-forward ACCEPTs everything leaving tailscale0).
# - The same for IPv6 with ip6tables (::1, fc00::/7, fe80::/10, host addresses) even though the network has no IPv6.
# Every rule outside the AIMO-* chains is a single jump that matches `-i aimo-sbx0`, so other containers and
# networks (docker0, hermes-network, host-network containers) are untouched.
#
# Usage: firewall.sh [apply|remove|status]   (default: apply)
set -eu

NETWORK=${AIMO_SANDBOX_NETWORK:-aimo-sbx}
BRIDGE=${AIMO_SANDBOX_BRIDGE:-aimo-sbx0}
CHAIN_FWD=AIMO-SBX
CHAIN_IN=AIMO-SBX-IN
CHAIN_PRE=AIMO-SBX-PRE
V4_BLOCK="127.0.0.0/8 10.0.0.0/8 100.64.0.0/10 172.16.0.0/12 192.168.0.0/16 169.254.0.0/16 0.0.0.0/8 224.0.0.0/4 240.0.0.0/4"
V6_BLOCK="::1/128 ::/128 ::ffff:0:0/96 fc00::/7 fe80::/10 ff00::/8"

log() { echo "aimo-sandbox-firewall: $*"; }

ensure_network() {
  command -v docker >/dev/null 2>&1 || { log "docker not found; skipping network creation"; return 0; }
  if docker network inspect "$NETWORK" >/dev/null 2>&1; then
    actual=$(docker network inspect "$NETWORK" --format '{{index .Options "com.docker.network.bridge.name"}}')
    if [ "$actual" != "$BRIDGE" ]; then
      log "ERROR: network $NETWORK exists with bridge '$actual', expected '$BRIDGE'; remove it (docker network rm $NETWORK) and re-run"
      exit 1
    fi
  else
    docker network create --driver bridge \
      --opt "com.docker.network.bridge.name=$BRIDGE" \
      --opt com.docker.network.bridge.enable_icc=false \
      --label org.aimo.sandbox=1 \
      "$NETWORK" >/dev/null
    log "created docker network $NETWORK (bridge $BRIDGE)"
  fi
}

host_addresses() { # $1 = 4|6
  ip -"$1" -o addr show scope global 2>/dev/null | awk '{print $4}' | cut -d/ -f1 | sort -u
}

# Chains are flushed and refilled one layer at a time (raw, then filter), so while one layer is being rebuilt on a
# re-apply the other is still in place.
ensure_chain() { # $1 = iptables|ip6tables, $2 = table, $3 = chain
  "$1" -w -t "$2" -N "$3" 2>/dev/null || true
  "$1" -w -t "$2" -F "$3"
}

ensure_jump() { # $1 = tool, $2 = table, $3 = parent chain, $4 = target chain
  "$1" -w -t "$2" -N "$3" 2>/dev/null || true
  if ! "$1" -w -t "$2" -C "$3" -i "$BRIDGE" -j "$4" 2>/dev/null; then
    "$1" -w -t "$2" -I "$3" 1 -i "$BRIDGE" -j "$4"
  fi
}

delete_jump() { # $1 = tool, $2 = table, $3 = parent chain, $4 = target chain
  while "$1" -w -t "$2" -C "$3" -i "$BRIDGE" -j "$4" 2>/dev/null; do "$1" -w -t "$2" -D "$3" -i "$BRIDGE" -j "$4"; done
}

fill_blocklist() { # $1 = tool, $2 = table, $3 = chain, $4 = 4|6, $5 = blocked ranges
  for net in $5; do "$1" -w -t "$2" -A "$3" -d "$net" -j DROP; done
  for addr in $(host_addresses "$4"); do "$1" -w -t "$2" -A "$3" -d "$addr" -j DROP; done
}

apply_family() { # $1 = tool, $2 = 4|6, $3 = blocked ranges
  tool=$1
  # raw PREROUTING: order-independent first layer.
  ensure_chain "$tool" raw "$CHAIN_PRE"
  fill_blocklist "$tool" raw "$CHAIN_PRE" "$2" "$3"
  "$tool" -w -t raw -A "$CHAIN_PRE" -m addrtype --dst-type LOCAL -j DROP
  "$tool" -w -t raw -A "$CHAIN_PRE" -j RETURN
  # filter DOCKER-USER: forwarded traffic; anything not dropped falls through to Docker's rules (public egress).
  ensure_chain "$tool" filter "$CHAIN_FWD"
  fill_blocklist "$tool" filter "$CHAIN_FWD" "$2" "$3"
  "$tool" -w -A "$CHAIN_FWD" -j RETURN
  # filter INPUT: nothing on the host accepts traffic from sandboxes.
  ensure_chain "$tool" filter "$CHAIN_IN"
  "$tool" -w -A "$CHAIN_IN" -j DROP
  # DOCKER-USER exists once docker has started; create it otherwise so the rules are in place before any sandbox.
  ensure_jump "$tool" raw PREROUTING "$CHAIN_PRE"
  ensure_jump "$tool" filter DOCKER-USER "$CHAIN_FWD"
  ensure_jump "$tool" filter INPUT "$CHAIN_IN"
}

remove_family() {
  tool=$1
  delete_jump "$tool" raw PREROUTING "$CHAIN_PRE"
  delete_jump "$tool" filter DOCKER-USER "$CHAIN_FWD"
  delete_jump "$tool" filter INPUT "$CHAIN_IN"
  "$tool" -w -t raw -F "$CHAIN_PRE" 2>/dev/null || true; "$tool" -w -t raw -X "$CHAIN_PRE" 2>/dev/null || true
  for c in "$CHAIN_FWD" "$CHAIN_IN"; do "$tool" -w -F "$c" 2>/dev/null || true; "$tool" -w -X "$c" 2>/dev/null || true; done
}

status() {
  for tool in iptables ip6tables; do
    echo "== $tool DOCKER-USER"; "$tool" -w -S DOCKER-USER 2>&1 || true
    echo "== $tool INPUT (aimo rules)"; "$tool" -w -S INPUT 2>&1 | grep -- "$BRIDGE" || true
    echo "== $tool $CHAIN_FWD"; "$tool" -w -S "$CHAIN_FWD" 2>&1 || true
    echo "== $tool $CHAIN_IN"; "$tool" -w -S "$CHAIN_IN" 2>&1 || true
    echo "== $tool raw PREROUTING (aimo rules)"; "$tool" -w -t raw -S PREROUTING 2>&1 | grep -- "$BRIDGE" || true
    echo "== $tool raw $CHAIN_PRE"; "$tool" -w -t raw -S "$CHAIN_PRE" 2>&1 || true
  done
}

[ "$(id -u)" = 0 ] || { log "must run as root"; exit 1; }
case "${1:-apply}" in
  apply)
    ensure_network
    apply_family iptables 4 "$V4_BLOCK"
    if command -v ip6tables >/dev/null 2>&1; then apply_family ip6tables 6 "$V6_BLOCK"; fi
    log "rules applied for bridge $BRIDGE"
    ;;
  remove)
    remove_family iptables
    if command -v ip6tables >/dev/null 2>&1; then remove_family ip6tables; fi
    log "rules removed (network $NETWORK left in place)"
    ;;
  status) status ;;
  *) echo "usage: $0 [apply|remove|status]" >&2; exit 2 ;;
esac
