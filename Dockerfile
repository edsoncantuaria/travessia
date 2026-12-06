# syntax=docker/dockerfile:1
# Imagem de produção da demo do Travessia: painel NestJS + SQLite montado da fixture do repositório.
FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npx prisma generate && npm run build \
    && npx prisma migrate diff --from-empty --to-schema-datamodel prisma/schema.prisma --script > schema.sql

FROM node:24-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY prisma prisma
# Client do Prisma gerado aqui (engine nativo musl/openssl 3); o CLI, o schema engine, a config
# do CLI (effect) e o typescript (peer opcional) só servem no build, e os runtimes wasm/edge do
# client não são usados no Node. Saem também as fontes (já estão em public/fonts), tipos,
# sourcemaps e docs dos pacotes.
RUN npm ci --omit=dev --no-audit --no-fund \
    && npx prisma generate \
    && rm -rf node_modules/prisma node_modules/@prisma/engines node_modules/@prisma/engines-version \
        node_modules/@prisma/fetch-engine node_modules/@prisma/get-platform node_modules/@prisma/debug \
        node_modules/@fontsource node_modules/.bin \
        node_modules/typescript node_modules/effect node_modules/@prisma/config \
    && cd node_modules/@prisma/client/runtime \
    && rm -f *wasm* edge* react-native* query_compiler* query_engine* \
    && cd /app/node_modules/.prisma/client \
    && rm -f query_engine_bg.wasm wasm* edge.js \
    && cd /app \
    && find node_modules -type f \( -name '*.d.ts' -o -name '*.d.mts' -o -name '*.d.cts' -o -name '*.map' -o -name '*.md' -o -name '*.markdown' \) -delete \
    && npm cache clean --force

# Runtime: Alpine com o Node 24 dos pacotes. icu-data-full: as datas do painel saem em pt-BR
# (toLocaleString), que o ICU reduzido não tem.
FROM alpine:3.24
ENV NODE_ENV=production \
    PORT=3000
RUN apk add --no-cache nodejs icu-data-full libssl3 \
    && addgroup -g 1000 node && adduser -u 1000 -G node -s /bin/sh -D node
WORKDIR /app
COPY --from=build --chown=node:node /app/package.json ./
COPY --from=build --chown=node:node /app/dist dist
COPY --from=deps --chown=node:node /app/node_modules node_modules
COPY --chown=node:node prisma prisma
COPY --chown=node:node views views
COPY --chown=node:node public public
COPY --chown=node:node fixtures fixtures
COPY --chown=node:node docker docker
COPY --from=build --chown=node:node /app/schema.sql docker/schema.sql
RUN mkdir -p /data \
    && chown node:node /data \
    && chmod +x docker/entrypoint.sh
USER node
VOLUME /data
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
    CMD wget -qO- http://127.0.0.1:3000/health || exit 1
ENTRYPOINT ["docker/entrypoint.sh"]
