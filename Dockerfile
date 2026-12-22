FROM denoland/deno:2.9.8 AS deno
FROM node:22.21.1-bookworm-slim@sha256:650d460b4e6b02411caa0e563838f07fafc9792314d5091859d837d8b070712b AS build
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates curl && rm -rf /var/lib/apt/lists/*
WORKDIR /opt/torlink
RUN git init && git remote add origin https://github.com/baairon/torlink.git && git fetch --depth 1 origin c9f0ab0e90e9d02b63ecbb860d0f51722893e579 && git checkout --detach FETCH_HEAD
COPY deploy/devvm/patches/torlink-durable.patch /tmp/torlink-durable.patch
COPY deploy/devvm/patches/torlink-recovery.patch /tmp/torlink-recovery.patch
RUN git apply --check /tmp/torlink-durable.patch && git apply /tmp/torlink-durable.patch && git apply /tmp/torlink-recovery.patch && npm ci && npm run build && npm prune --omit=dev && rm -rf .git
# Corresponding source and notices travel with the redistributed Swamp binary.
RUN git init /tmp/swamp-source && cd /tmp/swamp-source && git remote add origin https://github.com/swamp-club/swamp.git && git fetch --depth 1 origin 363a1dad37a424b7f59e3bbce366ad95a8109c00 && git checkout --detach FETCH_HEAD && git archive --format=tar.gz --prefix=swamp-source/ HEAD -o /tmp/swamp-source.tar.gz
RUN curl -fsSL https://github.com/swamp-club/swamp/releases/download/v20261105.030003.0-sha.363a1dad/swamp-linux-x86_64 -o /usr/local/bin/swamp && echo '76dee1c4138de46aea5c530f0b84c45980b5e3b6da934a40b5e8fd32ff146ad3  /usr/local/bin/swamp' | sha256sum -c - && chmod +x /usr/local/bin/swamp

FROM node:22.21.1-bookworm-slim@sha256:650d460b4e6b02411caa0e563838f07fafc9792314d5091859d837d8b070712b
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates rsync openssh-client iproute2 curl git tar perl python3 && rm -rf /var/lib/apt/lists/*
COPY --from=deno /usr/bin/deno /usr/local/bin/deno
COPY --from=build /usr/local/bin/swamp /usr/local/bin/swamp
COPY --from=build /opt/torlink /opt/torlink
COPY --from=build /tmp/swamp-source.tar.gz /usr/share/hoardarr/swamp-source.tar.gz
# Provide the local output of build-swamp-reader.py --reader as a named build context.
COPY --from=hoardarr-reader /swamp-hoardarr /usr/local/bin/swamp-reader
COPY --from=hoardarr-reader /swamp-hoardarr-source.tar.gz /usr/share/hoardarr/swamp-reader-source.tar.gz
RUN echo 'ee74cb32483baa42a65c5053ff667af4adda27e0c38d9209d8301adcbdcf8bf5  /usr/local/bin/swamp-reader' | sha256sum -c - && \
    echo '077322823710e6d85920562bfad6b5ca40ae686697ad4952c25008525a8ff3df  /usr/share/hoardarr/swamp-reader-source.tar.gz' | sha256sum -c - && \
    chmod 755 /usr/local/bin/swamp-reader && chmod 644 /usr/share/hoardarr/swamp-reader-source.tar.gz
WORKDIR /opt/hoardarr
COPY manifest.yaml deno.lock deno.json LICENSE README.md THIRD_PARTY_NOTICES.md ./
COPY extensions/models/ extensions/models/
COPY extensions/reports/ extensions/reports/
COPY src/ src/
COPY cli/ cli/
COPY bin/ bin/
COPY deploy/ deploy/
COPY examples/ examples/
COPY licenses/ licenses/
COPY terminal/ terminal/
COPY tests/terminal/fixtures/friday.json tests/terminal/fixtures/friday.json
RUN mkdir -p /home/node/.swamp/deno /home/node/.cache/deno && cp /usr/local/bin/deno /home/node/.swamp/deno/deno && chown -R node:node /home/node && chmod -R a+rX,go-w /opt/hoardarr /opt/torlink && chmod +x bin/hoardarr bin/hoardarr-terminal terminal/hoardarr deploy/compose/entrypoint.sh && ln -s /opt/hoardarr/bin/hoardarr-terminal /usr/local/bin/hoardarr-terminal
ENV HOARDARR_TERMINAL_DIR=/instance TORLINK_STATE_DIR=/state/torlink HOME=/home/node DENO_DIR=/home/node/.swamp/deno-cache HOARDARR_DENO=/usr/local/bin/deno
RUN mkdir -p /opt/hoardarr-cache && chown node:node /opt/hoardarr-cache
USER node
RUN DENO_DIR=/opt/hoardarr-cache deno cache --frozen cli/main.ts src/owner/installed.ts src/owner/action.ts extensions/models/*.ts extensions/reports/*.ts
ENTRYPOINT ["/opt/hoardarr/deploy/compose/entrypoint.sh"]
CMD ["help"]
