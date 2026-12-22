# AiMo project sandbox image: base toolchain only (Python 3 + pip/venv, Node.js, pinned OpenSpec CLI).
# Computation libraries are installed by agents on demand into the per-project venv at /project/.venv.
# Build with deploy/sandbox/build.sh so the tag matches deploy/sandbox/VERSION.
FROM node:22-bookworm-slim

ARG OPENSPEC_VERSION=1.12.0
ARG SANDBOX_VERSION=dev

LABEL org.opencontainers.image.title="aimo-sandbox" \
      org.opencontainers.image.version="${SANDBOX_VERSION}" \
      org.aimo.openspec.version="${OPENSPEC_VERSION}"

RUN set -eux; \
    apt-get update; \
    apt-get install -y --no-install-recommends python3 python3-venv python3-pip ca-certificates curl; \
    rm -rf /var/lib/apt/lists/* /var/cache/apt/* /usr/share/doc/* /usr/share/man/*; \
    npm install -g --omit=dev --no-audit --no-fund "@fission-ai/openspec@${OPENSPEC_VERSION}"; \
    npm cache clean --force; rm -rf /root/.npm /tmp/*; \
    userdel -r node 2>/dev/null || true; groupdel node 2>/dev/null || true; \
    groupadd -g 10001 aimo; \
    useradd -u 10001 -g 10001 -d /tmp -M -s /bin/bash aimo; \
    install -d -o 10001 -g 10001 -m 0755 /project

# (No COPY --chmod: India's docker builds with the legacy builder, BuildKit/buildx is not installed.)
COPY entrypoint.sh /usr/local/bin/aimo-sandbox-entrypoint
COPY aimo-exec.sh /usr/local/bin/aimo-exec
COPY aimo-kill.py /usr/local/bin/aimo-kill
COPY profile-venv.sh /etc/profile.d/aimo-venv.sh
RUN chmod 0755 /usr/local/bin/aimo-sandbox-entrypoint /usr/local/bin/aimo-exec /usr/local/bin/aimo-kill \
 && chmod 0644 /etc/profile.d/aimo-venv.sh

# The root filesystem is read-only at runtime; only /project (bind mount) and /tmp (tmpfs) are writable.
ENV AIMO_SANDBOX_VERSION=${SANDBOX_VERSION} \
    VIRTUAL_ENV=/project/.venv \
    PATH=/project/.venv/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
    HOME=/tmp \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    npm_config_cache=/tmp/.npm \
    npm_config_update_notifier=false \
    LANG=C.UTF-8

USER 10001:10001
WORKDIR /project
ENTRYPOINT ["/usr/local/bin/aimo-sandbox-entrypoint"]
