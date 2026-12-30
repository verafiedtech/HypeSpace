# Exercising the deploy script without a server

`vps-setup.sh` discovers how the target box is configured and generates from
what it finds, so most of what can go wrong is in that discovery — and none of
it needs a real server to test.

`mock-docker` stands in for `docker` and answers as four different boxes,
chosen with `SCENARIO`:

| SCENARIO  | The box it pretends to be                                   |
|-----------|-------------------------------------------------------------|
| `flags`   | Traefik configured by command-line flags (the common case)   |
| `labels`  | Traefik configured elsewhere; a routed service carries labels |
| `noacme`  | Traefik with no certificate resolver at all                   |
| `filecfg` | Traefik configured by `traefik.yml` (file provider)           |

Run one. **Point `APP_DIR` at a throwaway copy, never your working checkout** —
the script does `git reset --hard` on it:

    cp -r . /tmp/box && SCENARIO=flags APP_DIR=/tmp/box ENV_FILE=/tmp/box/env \
      PATH=$PWD/deploy/test:$PWD/deploy/test/..:$PATH \
      bash deploy/vps-setup.sh

`parse-test.sh` covers the discovery expressions on their own, including the
two cases that must return nothing rather than a plausible wrong name:

    bash deploy/test/parse-test.sh

## What has actually been verified, and what has not

Run against a fresh clone with no `node_modules`, which is the tree the image
builds from:

- `pnpm install --frozen-lockfile` at the pinned 10.28.0, against this lockfile
- both builds, producing `artifacts/api-server/dist/index.mjs` and
  `artifacts/hypespace/dist/public/index.html`
- those artefacts landing where the container resolves them: the server reads
  the frontend at `../../hypespace/dist/public` relative to its own `dist`,
  which from the image's WORKDIR is `/app/artifacts/hypespace/dist/public`
- the built server booting and serving both `/api/healthz` and the frontend
- `drizzle-kit push` resolving and applying the schema

Not verified, because it needs the server:

- the `node:22-slim` base image and `corepack prepare`
- Traefik actually picking up the container labels
- the ACME certificate being issued for the hostname
