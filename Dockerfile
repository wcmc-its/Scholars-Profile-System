# syntax=docker/dockerfile:1

# Scholars Profile System — production container image.
#
# Multi-stage build (deps -> build -> runtime). Pairs with `output: "standalone"`
# in next.config.ts: the runtime stage ships only Next's standalone server
# bundle and runs as the unprivileged `node` user. ADR-008, Phase 0.

# ---- Base -------------------------------------------------------------------
# Pinned by digest (the multi-arch index, not a per-arch manifest) so a rebuild
# of the same commit gets the same base layers. The tag is kept for
# readability; Dependabot's docker ecosystem bumps the digest with a PR.
FROM node:26-bookworm-slim@sha256:0042e17d232a87a2cd485be1da7900fca4d10a4ad11b29e9285da1d2e54798c9 AS base
WORKDIR /app
# Security patches the pinned base lags on (Inspector). The Debian upgrade
# pulls bookworm-security fixes (pam, zlib, libzstd, ...); unpinned on purpose
# so every build gets the current point fixes. npm is pinned to the newest 11.x,
# whose bundled undici/brace-expansion/ip-address clear the critical/high
# findings in the npm 11.20.0 that node 26.13.1 ships.
# ponytail: drop the npm line once the node base image bundles >= 11.21.3.
RUN apt-get update && apt-get upgrade -y --no-install-recommends \
  && rm -rf /var/lib/apt/lists/* \
  && npm install -g npm@11.21.3 && npm cache clean --force

# ---- Dependencies -----------------------------------------------------------
# Installed against the lockfile in a cache-friendly layer. `npm ci` runs the
# repo `postinstall` (prisma generate), so the Prisma schema is copied first.
FROM base AS deps
COPY package.json package-lock.json ./
COPY prisma ./prisma
RUN npm ci

# ---- Build ------------------------------------------------------------------
FROM base AS build
ENV NEXT_TELEMETRY_DISABLED=1
# Next 16's in-build TypeScript pass OOMs at Node's default heap on an 8 GB
# Docker Desktop VM (~2 GB); 4 GB matches what the 16 GB CI runner gets anyway.
ENV NODE_OPTIONS=--max-old-space-size=4096
# Version-skew protection. NEXT_DEPLOYMENT_ID (the deploying commit SHA, passed
# as a build-arg by the Deploy workflow) is inlined by Next into both the client
# and server bundles. When a browser loaded from an older build makes a
# client-side <Link>/RSC navigation that lands on a newer running task -- every
# staging deploy fully swaps the single Fargate task -- Next compares the build
# IDs and falls back to a hard navigation instead of silently dropping the click
# (the "tab does nothing during a deploy" symptom). Empty when unset (local / CI
# `next build`) -> skew protection inert, build byte-for-byte unchanged.
ARG NEXT_DEPLOYMENT_ID=""
ENV NEXT_DEPLOYMENT_ID=$NEXT_DEPLOYMENT_ID
# #1503 — shared S3 ISR cacheHandler switch. next.config.ts reads this during
# `next build` (standalone bakes the resolved config), so it MUST arrive as a
# build-arg, not a runtime task-def env. Empty/"off" (default, incl. local/CI
# builds) → Next's built-in handler, byte-identical. The Deploy workflow passes
# "on" per env once the env's IsrCacheBucket is provisioned.
ARG NEXT_ISR_CACHE_S3="off"
ENV NEXT_ISR_CACHE_S3=$NEXT_ISR_CACHE_S3
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# lib/generated/ is excluded from the build context (.dockerignore); regenerate
# the Prisma client against the in-image schema, then build.
RUN npx prisma generate && npm run build

# ---- Prisma CLI closure -----------------------------------------------------
# The migrate task (sps-migrate-*) reuses the runtime image with entrypoint
# `node node_modules/prisma/build/index.js migrate deploy`, but Next standalone tracing drops the Prisma CLI
# and its full dependency closure -- the CLI is never imported by server code,
# and its config loader (@prisma/config) eagerly requires effect, c12,
# deepmerge-ts, empathic, etc. (plus dotenv, which prisma.config.ts imports).
# Copy that closure out of the `deps` stage's lockfile install: the script walks
# package-lock.json from `prisma` and `dotenv` and copies each package at its
# locked path, so the CLI is byte-for-byte the locked version -- no unlocked
# `npm install` in the image build.
FROM base AS prismacli
COPY --from=deps /app/node_modules /app/node_modules
COPY package-lock.json /app/package-lock.json
COPY scripts/docker/prisma-cli-closure.mjs /tmp/prisma-cli-closure.mjs
RUN node /tmp/prisma-cli-closure.mjs /app /pris/node_modules prisma dotenv

# ---- ETL image --------------------------------------------------------------
# Batch image for the `sps-etl-*` Fargate task family (Step Functions
# nightly/weekly/annual) and the manual `search:index` build. Every `etl:*`
# script is `tsx etl/<source>/index.ts` and `search:index` is
# `tsx etl/search-index/index.ts` -- `tsx` is a devDependency and the source
# trees (`etl/`, `lib/`) are not in the standalone runtime, so that image
# exits 127 on these (#454). This stage keeps the full dependency tree from
# `deps` (incl. `tsx`) and the whole source subset, and regenerates the Prisma
# client in-image. tsx resolves the `@/` -> `./` path alias from tsconfig.json
# exactly as local dev does. Built/pushed to the dedicated `scholars-etl-*`
# ECR repo; never the standalone app image. The per-task command is supplied
# by ECS containerOverrides (EtlStack) / the run-task runbook.
FROM base AS etl
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
# Prisma's engines probe for libssl to select the matching engine build; the
# slim base omits openssl, which can misdetect to a 1.1.x engine for the TLS
# connections the source loaders make to Aurora / external DBs. Match the
# runtime stage and install OpenSSL 3.0 + CA certs before dropping privileges.
# unzip: the patent-citations extract streams the PatentsView zips (unzip -p).
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates unzip \
  && rm -rf /var/lib/apt/lists/*
COPY --from=deps --chown=node:node /app/node_modules ./node_modules
# Whole source subset (.dockerignore strips node_modules/.next/cdk/.env/etc.),
# so no transitive import is missed.
COPY --chown=node:node . .
# lib/generated/ is excluded from the build context (.dockerignore); regenerate
# the Prisma client against the in-image schema.
RUN npx prisma generate
USER node
# Default is a harmless no-op: every task overrides `command` (npm run
# etl:<source> / search:index). Documents the contract for an ad-hoc `docker run`.
CMD ["node", "-e", "console.log('SPS ETL image -- supply a command, e.g. npm run etl:ed or npm run search:index')"]

# ---- Runtime ----------------------------------------------------------------
FROM base AS runtime
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000
ENV HOSTNAME=0.0.0.0
# Prisma's schema/query engines probe for libssl to pick the matching engine
# build; bookworm-slim omits the openssl package, so Prisma misdetects and
# falls back to an openssl-1.1.x engine -- a risk for the TLS connection the
# migrate task makes to Aurora. Install openssl (Debian OpenSSL 3.0) + CA certs
# so the correct engine is selected. Run as root before dropping to `node`.
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*
# #3340: drop the npm CLI the node base image bundles. Nothing here runs npm
# (the server is `node server.js`; migrate calls the Prisma CLI through node),
# and its own deps carry the Inspector critical/high findings. The ETL stage
# keeps npm because its tasks run `npm run` / `npx tsx`.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx
USER node
# Next standalone output: a self-contained server with a trimmed node_modules.
# `.next/static` is copied alongside it per the Next.js deployment docs. The
# app ships no `public/` directory — robots.txt, sitemap.xml, and llms.txt are
# route handlers and there are no other static assets — so nothing else is
# copied.
COPY --from=build --chown=node:node /app/.next/standalone ./
COPY --from=build --chown=node:node /app/.next/static ./.next/static

# Prisma migrate assets for the shared `sps-migrate-*` task (entrypoint
# `node node_modules/prisma/build/index.js migrate deploy`). Next standalone tracing omits the schema, the
# migration SQL, the config file, and the CLI closure -- none are server-code
# imports -- so add them here. The CLI closure comes from the `prismacli` stage
# (the locked transitive closure incl. the Linux schema-engine binary) overlaid
# onto the standalone node_modules; the app's own deps are untouched since
# `prisma` pulls neither @prisma/client nor the mariadb adapter, and any shared
# package lands at the same locked version and path it has in the full tree. The schema
# declares no migrate-time driver adapter, so the native schema engine connects
# directly from DATABASE_URL -- no JS driver needed.
COPY --from=build --chown=node:node /app/prisma ./prisma
COPY --from=build --chown=node:node /app/prisma.config.ts ./prisma.config.ts
# DB_TLS (verified TLS to Aurora). prisma.config.ts imports lib/db-tls.ts (node
# builtins only) to add the schema engine's TLS params, and both the app's
# mariadb pools and the schema engine read the RDS CA bundle from
# /app/certs/rds-global-bundle.pem. Neither is a traced server import, so copy
# them explicitly. The ETL stage gets both from its whole-source COPY.
COPY --from=build --chown=node:node /app/lib/db-tls.ts ./lib/db-tls.ts
COPY --from=build --chown=node:node /app/certs ./certs
COPY --from=prismacli --chown=node:node /pris/node_modules ./node_modules
# .bin/prisma must be a real symlink: Docker COPY dereferences it into a plain
# file under .bin/, breaking the CLI's __dirname-relative load of
# prisma_schema_build_bg.wasm. Recreate it pointing into prisma/build/. The
# closure copy carries no .bin/ of its own, so create the directory first.
RUN mkdir -p node_modules/.bin && ln -sf ../prisma/build/index.js node_modules/.bin/prisma

# #1846 — the ISR cacheHandler namespaces its S3 keys per deploy using
# NEXT_DEPLOYMENT_ID at RUNTIME. The build stage's ENV (line ~33) does not cross
# this FROM boundary, and Next does not surface its inlined deployment id back to
# process.env, so re-declare the build-arg here and export it. Same value the
# build stage receives (Deploy passes one --build-arg to every stage). Placed
# after the COPY layers so the per-deploy value never invalidates the apt-get
# cache layer above. Empty for local/CI builds → the handler's "nodeploy"
# fallback (no bucket there anyway).
ARG NEXT_DEPLOYMENT_ID=""
ENV NEXT_DEPLOYMENT_ID=$NEXT_DEPLOYMENT_ID

EXPOSE 3000
CMD ["node", "server.js"]
