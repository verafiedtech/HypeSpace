# HypeSpace as a container, for a box where something else already owns 80/443.
#
# One stage builds the workspace, the second carries the result. The whole
# tree is copied rather than pruned because pnpm's node_modules is a web of
# symlinks into .pnpm; copying it wholesale is the version that reliably runs.
FROM node:22-slim AS build
# Pinned rather than left to corepack's default: the lockfile is v9.0 and this
# is the version it is known to install cleanly with. A different major can
# reject it under --frozen-lockfile.
ENV PNPM_VERSION=10.28.0
WORKDIR /app
RUN corepack enable && corepack prepare "pnpm@$PNPM_VERSION" --activate
# The repo's preinstall hook refuses npm and yarn, so pnpm is not optional.
COPY . .
RUN pnpm install --frozen-lockfile \
 && pnpm --filter @workspace/api-server run build \
 && pnpm --filter @workspace/hypespace run build

FROM node:22-slim
RUN apt-get update -qq && apt-get install -y -qq --no-install-recommends curl \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build /app /app
# drizzle-kit runs from here for the schema push, so pnpm is needed at runtime
# too; devDependencies came across with the tree above.
ENV PNPM_VERSION=10.28.0
RUN corepack enable && corepack prepare "pnpm@$PNPM_VERSION" --activate

# The server resolves the frontend at ../../hypespace/dist/public and writes
# uploaded campaign images to ./public, both relative to this directory.
WORKDIR /app/artifacts/api-server
ENV NODE_ENV=production PORT=3000
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s \
  CMD curl -fsS http://127.0.0.1:3000/api/healthz || exit 1
CMD ["node", "dist/index.mjs"]
