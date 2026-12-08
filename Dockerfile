ARG BASE_IMAGE=nousresearch/hermes-agent@sha256:0baca7f8fc79c3cac0b06d3537e8d2e98b5ee1283f2d7d73a763d42cabfa579b
FROM ${BASE_IMAGE} AS debian-runtime

USER root
RUN apt-get -o Acquire::Retries=2 update \
    && DEBIAN_FRONTEND=noninteractive apt-get -y upgrade \
    && rm -rf /var/lib/apt/lists/*

FROM debian-runtime AS security-backports
RUN --mount=type=bind,source=scripts/container/build-openssh-backport.sh,target=/tmp/build-openssh.sh \
    sh /tmp/build-openssh.sh

FROM debian-runtime AS libxml-backport
RUN --mount=type=bind,source=scripts/container/build-libxml-backport.sh,target=/tmp/build-libxml.sh \
    --mount=type=bind,source=scripts/container/libxml2-catalog-backport.patch,target=/tmp/libxml2-catalog-backport.patch \
    sh /tmp/build-libxml.sh

FROM debian-runtime AS curl-backport
RUN --mount=type=bind,source=scripts/container/build-curl-backport.sh,target=/tmp/build-curl.sh \
    --mount=type=bind,source=scripts/container/curl-8.14.1-stable-adaptations.patch,target=/tmp/curl-8.14.1-stable-adaptations.patch \
    sh /tmp/build-curl.sh

FROM debian-runtime AS python-backport
RUN --mount=type=bind,source=scripts/container/build-python-backport.sh,target=/tmp/build-python.sh \
    --mount=type=bind,source=scripts/container/python3.13-stable-adaptations.patch,target=/tmp/python3.13-stable-adaptations.patch \
    sh /tmp/build-python.sh

FROM debian-runtime AS expat-backport
RUN --mount=type=bind,source=scripts/container/build-expat-backport.sh,target=/tmp/build-expat.sh \
    sh /tmp/build-expat.sh

FROM debian-runtime AS git-backport
RUN --mount=type=bind,source=scripts/container/build-git-backport.sh,target=/tmp/build-git.sh \
    sh /tmp/build-git.sh

FROM debian-runtime AS openssl-backport
RUN --mount=type=bind,source=scripts/container/build-openssl-backport.sh,target=/tmp/build-openssl.sh \
    sh /tmp/build-openssl.sh \
    && rm -rf /backport-src /var/lib/apt/lists/*

FROM debian-runtime AS hermes-system-runtime
RUN --mount=type=bind,from=security-backports,source=/backport-packages,target=/backport-packages \
    --mount=type=bind,from=libxml-backport,source=/backport-packages,target=/libxml-packages \
    --mount=type=bind,from=curl-backport,source=/backport-packages,target=/curl-packages \
    --mount=type=bind,from=python-backport,source=/backport-packages,target=/python-packages \
    --mount=type=bind,from=expat-backport,source=/backport-packages,target=/expat-packages \
    --mount=type=bind,from=git-backport,source=/backport-packages,target=/git-packages \
    --mount=type=bind,from=openssl-backport,source=/backport-packages,target=/openssl-packages \
    --mount=type=bind,source=scripts/container/install-runtime-packages.sh,target=/tmp/install-runtime-packages.sh \
    --mount=type=bind,source=scripts/container/debian-runtime-packages.list,target=/tmp/debian-runtime-packages.list \
    sh /tmp/install-runtime-packages.sh

FROM hermes-system-runtime AS hermes-python-build
RUN --mount=type=bind,from=expat-backport,source=/backport-packages,target=/expat-packages \
    --mount=type=bind,from=openssl-backport,source=/backport-packages,target=/openssl-packages \
    --mount=type=bind,source=scripts/container/build-hermes-python.sh,target=/tmp/build-hermes-python.sh \
    sh /tmp/build-hermes-python.sh

FROM hermes-system-runtime AS hermes-runtime
RUN --mount=type=bind,source=scripts/container/refresh-hermes-runtime.py,target=/tmp/refresh-hermes-runtime.py \
    --mount=type=bind,source=scripts/container/npm-12.2.2-tar8.patch,target=/tmp/npm-tar8.patch \
    --mount=type=bind,from=hermes-python-build,source=/python-runtime,target=/python-runtime \
    /usr/local/bin/python3 /tmp/refresh-hermes-runtime.py \
    && node --version && npm --version && npx --version \
    && /opt/hermes/.venv/bin/python --version \
    && /opt/hermes/.venv/bin/hermes --version
RUN chmod 0644 /opt/hermes/pm/lock.json
RUN --mount=type=bind,source=scripts/container/hermes-whatsapp-bridge-ws.patch,target=/tmp/whatsapp-bridge-ws.patch \
    git -C /opt/hermes apply --whitespace=error /tmp/whatsapp-bridge-ws.patch \
    && node -e "const lock = require('/opt/hermes/scripts/whatsapp-bridge/package-lock.json'); if (lock.packages['node_modules/ws'].version !== '8.23.0') process.exit(1)"

FROM debian-runtime AS studio-build
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    make \
    g++ \
    && rm -rf /var/lib/apt/lists/*

COPY .nvmrc /tmp/hermes-web-ui-node-version
RUN NODE_VERSION=$(cat /tmp/hermes-web-ui-node-version) \
    && ARCH=$(dpkg --print-architecture) \
    && if [ "$ARCH" = "amd64" ]; then NODE_ARCH="x64"; else NODE_ARCH="$ARCH"; fi \
    && NODE_FILE="node-v${NODE_VERSION}-linux-${NODE_ARCH}.tar.gz" \
    && NODE_DOWNLOAD="https://nodejs.org/dist/v${NODE_VERSION}" \
    && cd /tmp \
    && curl -fsSLO "${NODE_DOWNLOAD}/${NODE_FILE}" \
    && curl -fsSLO "${NODE_DOWNLOAD}/SHASUMS256.txt" \
    && sha256sum --ignore-missing --check SHASUMS256.txt \
    && tar -xzf "$NODE_FILE" -C /usr/local --strip-components=1 \
    && rm -f "$NODE_FILE" SHASUMS256.txt hermes-web-ui-node-version \
    && node --version

WORKDIR /app

COPY package*.json ./
# Increase Node.js memory limit to prevent OOM during build
ENV NODE_OPTIONS=--max-old-space-size=4096
RUN npm ci --ignore-scripts --no-audit && npm rebuild node-pty

COPY . .

RUN npm run build

RUN mkdir /runtime-dependencies \
    && cp package*.json /runtime-dependencies/ \
    && cd /runtime-dependencies \
    && npm ci --omit=dev --ignore-scripts --offline --no-audit \
    && npm rebuild node-pty --offline

FROM hermes-runtime AS studio
ARG HERMES_UID=10000
ARG HERMES_GID=10000
RUN apt-get update && apt-get install -y --no-install-recommends bzip2 \
    && rm -rf /var/lib/apt/lists/* \
    && test "$HERMES_UID" -gt 0 && test "$HERMES_GID" -gt 0 \
    && install -d -m 0755 -o "$HERMES_UID" -g "$HERMES_GID" \
       /home/agent /home/agent/.hermes /home/agent/.hermes-web-ui

WORKDIR /app
COPY --from=studio-build /usr/local/bin/node /usr/local/bin/node
COPY --from=studio-build /app/dist ./dist
COPY --from=studio-build /runtime-dependencies/node_modules ./node_modules
COPY LICENSE package.json ./
COPY bin ./bin

ENV NODE_ENV=production
ENV HOME=/home/agent
ENV HERMES_HOME=/home/agent/.hermes
ENV HERMES_WEB_UI_MANAGED_BY_IMAGE=true

EXPOSE 6060

RUN if ! getent group "$HERMES_GID" >/dev/null; then \
      groupadd --gid "$HERMES_GID" "quant-studio-$HERMES_GID"; \
    fi \
    && if ! getent passwd "$HERMES_UID" >/dev/null; then \
      useradd --uid "$HERMES_UID" --gid "$HERMES_GID" --home-dir /home/agent --no-create-home \
        --shell /bin/sh "quant-studio-$HERMES_UID"; \
    fi

USER ${HERMES_UID}:${HERMES_GID}
ENTRYPOINT ["node", "dist/server/index.js"]
CMD []
