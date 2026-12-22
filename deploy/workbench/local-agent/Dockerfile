FROM node:24-bookworm-slim
ARG PI_VERSION=1.5.0
RUN apt-get update && apt-get install -y --no-install-recommends bash ca-certificates git ripgrep fd-find python3 && ln -s /usr/bin/fdfind /usr/local/bin/fd && rm -rf /var/lib/apt/lists/*
WORKDIR /opt/aimo-pi
RUN npm init -y && npm install --ignore-scripts --save-exact @earendil-works/pi-coding-agent@${PI_VERSION} @earendil-works/pi-mcp@${PI_VERSION} ajv@8.17.1
COPY wrapper.mjs ./
LABEL org.aimo.pi.version="1.5.0" org.aimo.pi.protocol="2" org.aimo.pi.mode="tool-executor"
ENV PI_OFFLINE=1 PI_CODING_AGENT_DIR=/tmp/pi HOME=/tmp
USER 1000:1000
WORKDIR /workspace
ENTRYPOINT ["node", "/opt/aimo-pi/wrapper.mjs"]
