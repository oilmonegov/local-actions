# A machine for PHP projects. GitHub's own has PHP and the libraries a browser needs already in it. act's smaller copy
# has not, and fetching them in every job is slow, so they are put in here once.
FROM catthehacker/ubuntu:act-latest

ARG PHP_VERSION=8.5
ARG PHP_TOOLS=composer:v2
ARG PHP_COVERAGE=pcov
ARG PLAYWRIGHT_VERSION=1.65.1
ARG SETUP_PHP=c91f2a269170e088f7ac26baf75b2ed61772ce8a

# The same action that workflows use, told that it is in a job of act's, because it chooses what to install by that. In a
# real job it then finds PHP, and only switches it to what the job asks for.
RUN set -eu; \
    git init -q /tmp/setup-php; cd /tmp/setup-php; \
    git fetch -q --depth 1 https://github.com/shivammathur/setup-php "$SETUP_PHP"; \
    git checkout -q FETCH_HEAD; \
    touch /tmp/env /tmp/path /tmp/output; \
    env ACT=true CI=true GITHUB_ACTIONS=true ImageOS=ubuntu20 RUNNER_OS=Linux RUNNER_TEMP=/tmp \
        RUNNER_TOOL_CACHE=/opt/hostedtoolcache RUNNER_USER=root \
        INPUT_PHP-VERSION="$PHP_VERSION" INPUT_TOOLS="$PHP_TOOLS" INPUT_COVERAGE="$PHP_COVERAGE" \
        GITHUB_ENV=/tmp/env GITHUB_PATH=/tmp/path GITHUB_OUTPUT=/tmp/output \
        node dist/index.js; \
    php --version; \
    rm -rf /tmp/setup-php /tmp/env /tmp/path /tmp/output

RUN if [ -n "$PLAYWRIGHT_VERSION" ]; then \
        apt-get update \
        && npx --yes "playwright@$PLAYWRIGHT_VERSION" install-deps chromium \
        && rm -rf /var/lib/apt/lists/* /root/.npm; \
    fi
