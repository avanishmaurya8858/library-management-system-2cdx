FROM node:24.12.0-bookworm-slim@sha256:7326fb2dbdce998edd72140946851be64ef4a643e8715e138ca467e8e9d92c99 AS manifests
WORKDIR /library
COPY package.json package-lock.json ./
COPY apps/gateway/package.json apps/gateway/
COPY apps/auth/package.json apps/auth/
COPY apps/user/package.json apps/user/
COPY apps/borrowing/package.json apps/borrowing/
COPY apps/catalog/package.json apps/catalog/
COPY apps/fine/package.json apps/fine/
COPY apps/notification/package.json apps/notification/
COPY apps/search/package.json apps/search/
COPY apps/report/package.json apps/report/
COPY packages/runtime/package.json packages/runtime/
COPY packages/contracts/package.json packages/contracts/

FROM manifests AS build
# Native CPU libraries in the lockfile include Linux prebuilds.
RUN --mount=type=cache,target=/root/.npm npm ci --ignore-scripts --no-fund --no-audit
COPY tsconfig.base.json .
COPY packages packages
COPY apps apps
RUN npm run build && for app in apps/*; do \
    mkdir -p /release/$app && cp -r $app/dist /release/$app/ && \
    if [ -d $app/migrations ]; then cp -r $app/migrations /release/$app/; fi; done

FROM manifests AS base
ENV NODE_ENV=production LIBRARY_NETWORK=container

FROM base AS migrate
RUN --mount=type=cache,target=/root/.npm npm ci --omit=dev --workspace=apps/auth --workspace=apps/catalog --ignore-scripts --no-fund --no-audit
COPY --from=build /library/packages/runtime/dist packages/runtime/dist
COPY --from=build /library/packages/contracts/dist packages/contracts/dist
COPY --from=build /release/apps apps
COPY fixtures fixtures
COPY deploy/migrate.mjs deploy/
USER node
CMD ["node", "deploy/migrate.mjs"]

FROM base AS application
ARG APP
RUN --mount=type=cache,target=/root/.npm npm ci --omit=dev --workspace=apps/${APP} --ignore-scripts --no-fund --no-audit
COPY --from=build /library/packages/runtime/dist packages/runtime/dist
COPY --from=build /library/packages/contracts/dist packages/contracts/dist
COPY --from=build /release/apps/${APP}/dist/ apps/${APP}/dist/
COPY fixtures fixtures
COPY tools/catalog-check.mjs tools/
USER node
WORKDIR /library/apps/${APP}
CMD ["node", "dist/server.js"]
