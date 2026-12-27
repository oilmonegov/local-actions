# The runner: act, which reads the same workflow files as GitHub, and the screen that shows its runs.
FROM node:24-bookworm-slim

ARG TARGETARCH
ARG ACT_VERSION=0.2.99
ENV ACT_VERSION=$ACT_VERSION NODE_OPTIONS=--disable-warning=ExperimentalWarning

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl git tini \
    && rm -rf /var/lib/apt/lists/* \
    && git config --system --add safe.directory '*'

RUN set -eu; \
    case "$TARGETARCH" in \
        arm64) file=act_Linux_arm64.tar.gz; sum=e7544abd0d74a06fd63a158a45c0f935c54a3f8759bf4c615034b1eb66d3a950 ;; \
        amd64) file=act_Linux_x86_64.tar.gz; sum=244abf6b011257ae959be907d618a8243863991020190c9107e151b545e32cdd ;; \
        *) echo "No act for $TARGETARCH"; exit 1 ;; \
    esac; \
    curl -fsSL -o /tmp/act.tar.gz "https://github.com/nektos/act/releases/download/v${ACT_VERSION}/${file}"; \
    echo "$sum  /tmp/act.tar.gz" | sha256sum --check; \
    tar -xzf /tmp/act.tar.gz -C /usr/local/bin act; \
    rm /tmp/act.tar.gz

WORKDIR /app
# npm leaves the lock file out of a package it installs. The one dependency has an exact version, and none of its own.
COPY package*.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY . ./

ENTRYPOINT ["tini", "--"]
CMD ["node", "server.mjs"]
