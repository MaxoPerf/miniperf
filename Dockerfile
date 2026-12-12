FROM node:22.22.0-bookworm-slim@sha256:dd9d21971ec4395903fa6143c2b9267d048ae01ca6d3ea96f16cb30df6187d94 AS build
WORKDIR /opt/miniperf
COPY package.json package-lock.json tsconfig.json ./
COPY packages/sdk/package.json packages/sdk/package.json
RUN npm ci --ignore-scripts
COPY src src
COPY schemas/catalog.d.ts schemas/catalog.d.ts
COPY packages/sdk packages/sdk
RUN npm run build && npm prune --omit=dev --ignore-scripts

FROM node:22.22.0-bookworm-slim@sha256:dd9d21971ec4395903fa6143c2b9267d048ae01ca6d3ea96f16cb30df6187d94
LABEL org.opencontainers.image.title="miniperf" \
      org.opencontainers.image.source="https://github.com/MaxoPerf/miniperf" \
      org.opencontainers.image.licenses="Apache-2.0"
WORKDIR /opt/miniperf
COPY --from=build /opt/miniperf/node_modules node_modules
COPY --from=build /opt/miniperf/dist dist
COPY --from=build /opt/miniperf/packages/sdk/package.json packages/sdk/package.json
COPY --from=build /opt/miniperf/packages/sdk/dist packages/sdk/dist
COPY --from=build /opt/miniperf/packages/sdk/bin packages/sdk/bin
COPY packages/sdk/LICENSE packages/sdk/LICENSE
COPY package.json LICENSE ./
COPY schemas schemas
COPY examples examples
COPY agent-skill agent-skill
RUN mkdir /work && chown node:node /work && chmod +x dist/cli.js dist/converters/*2yaml.js \
    && ln -s /opt/miniperf/dist/cli.js /usr/local/bin/miniperf \
    && for name in jmx2yaml swagger2yaml soapui2yaml; do ln -s /opt/miniperf/dist/converters/$name.js /usr/local/bin/$name; done
USER node
WORKDIR /work
ENTRYPOINT ["miniperf"]
