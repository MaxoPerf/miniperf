FROM node:22.22.0-bookworm-slim@sha256:dd9d21971ec4395903fa6143c2b9267d048ae01ca6d3ea96f16cb30df6187d94 AS build
WORKDIR /opt/miniperf
COPY package.json package-lock.json tsconfig.json ./
COPY packages/sdk/package.json packages/sdk/package.json
# Our CI gives the certificate of its download proxy. The lock file fixes the content of every package.
RUN --mount=type=secret,id=ca sh -c 'if [ -f /run/secrets/ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/ca; fi; npm ci --ignore-scripts'
COPY src src
COPY schemas/catalog.d.ts schemas/catalog.d.ts
COPY packages/sdk packages/sdk
RUN npm run build
COPY LICENSE README.md ./
COPY third-party-licenses third-party-licenses
COPY docs docs
COPY site/guides/*.md site/guides/
COPY site/assets/monitoring.svg site/assets/
COPY native/dotnet native/dotnet
COPY schemas schemas
COPY keys keys
COPY examples examples
COPY agent-skill agent-skill
COPY scripts/locked-runtime.mjs scripts/cli-archive.mjs scripts/
RUN --network=none node scripts/locked-runtime.mjs /runtime

FROM node:22.22.0-bookworm-slim@sha256:dd9d21971ec4395903fa6143c2b9267d048ae01ca6d3ea96f16cb30df6187d94
LABEL org.opencontainers.image.title="miniperf" \
      org.opencontainers.image.source="https://github.com/MaxoPerf/miniperf" \
      org.opencontainers.image.licenses="Apache-2.0"
COPY --from=build /runtime/node_modules /opt/runtime/node_modules
COPY --from=build /runtime/runtime.json /runtime/package-lock.json /opt/runtime/
# Texts for installed packages that ship none, checked by scripts/ci/qualify-standalone.py.
COPY third-party-licenses image-licenses /opt/licenses/third-party/
RUN ln -s /opt/runtime/node_modules/@maxoperf/miniperf /opt/miniperf && \
    mkdir /work && chown node:node /work && \
    for name in miniperf jmx2yaml swagger2yaml soapui2yaml; do ln -s /opt/runtime/node_modules/.bin/$name /usr/local/bin/$name; done
USER node
WORKDIR /work
ENTRYPOINT ["miniperf"]
