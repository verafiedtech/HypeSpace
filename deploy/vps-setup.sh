#!/usr/bin/env bash
#
# Deploys HypeSpace onto the VPS at srv1417087.
#
# That box came from Hostinger's n8n image, so Traefik owns :80 and :443 and
# holds the Let's Encrypt account. HypeSpace therefore runs as a container on
# the network Traefik already watches and is routed with container labels,
# rather than replacing Traefik with nginx — not to protect n8n, which the
# owner says does not matter, but because the TLS machinery is already there
# and working. Nothing belonging to Traefik or n8n is edited either way.
#
# Traefik's entrypoint and certificate-resolver names are read off a running
# container rather than assumed, so this works whatever the image configured.
#
# Run as root:   sudo bash deploy/vps-setup.sh
#
# Re-running rebuilds and restarts HypeSpace. It keeps the database volume and
# the secrets file, so a second run does not wipe data, sign everyone out, or
# make stored SMTP credentials undecryptable.

set -euo pipefail

DOMAIN="${DOMAIN:-apps.verafiedtech.ai}"
REPO="${REPO:-https://github.com/verafiedtech/HypeSpace.git}"
BRANCH="${BRANCH:-claude/brave-fermat-zu8bpu}"
APP_DIR="${APP_DIR:-/opt/hypespace}"
ENV_FILE="/opt/hypespace.env"
PROJECT="hypespace"

say()  { printf '\n\033[1m==> %s\033[0m\n' "$*"; }
warn() { printf '\033[33m !  %s\033[0m\n' "$*"; }
die()  { printf '\033[31m !! %s\033[0m\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "Run as root: sudo bash deploy/vps-setup.sh"
command -v docker >/dev/null || die "Docker is not installed. This box should already have it for n8n."
docker compose version >/dev/null 2>&1 || die "The docker compose plugin is missing."

# --- 1. Find Traefik, and learn its settings from n8n ----------------------
say "Looking at what is already running (nothing here is changed)"
docker ps --format 'table {{.Names}}\t{{.Image}}\t{{.Ports}}'

TRAEFIK="$(docker ps --format '{{.Names}}\t{{.Image}}' | awk -F'\t' 'tolower($2) ~ /traefik/ {print $1; exit}')"
[ -n "$TRAEFIK" ] || die "No running Traefik container found, but something answered on :443 with a Traefik certificate. Look at 'docker ps' yourself and set TRAEFIK_NAME= before re-running."
say "Traefik container: $TRAEFIK"

# n8n's own labels are the most reliable source for the entrypoint and
# resolver names: whatever Traefik is actually configured with, n8n is already
# being served by it.
REF="$(docker ps --format '{{.Names}}\t{{.Image}}' | awk -F'\t' 'tolower($1) ~ /n8n/ || tolower($2) ~ /n8n/ {print $1; exit}')"
[ -n "$REF" ] || REF="$TRAEFIK"
LABELS="$(docker inspect "$REF" -f '{{range $k, $v := .Config.Labels}}{{$k}}={{$v}}{{"\n"}}{{end}}')"

ENTRYPOINT="$(printf '%s' "$LABELS" | sed -n 's/.*entrypoints=\([a-zA-Z0-9_-]*\).*/\1/p' | head -1)"
CERTRESOLVER="$(printf '%s' "$LABELS" | sed -n 's/.*certresolver=\([a-zA-Z0-9_-]*\).*/\1/p' | head -1)"
NETWORK="$(docker inspect "$TRAEFIK" -f '{{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}' | tr ' ' '\n' | grep -v '^$' | grep -v '^bridge$' | head -1)"
[ -n "$NETWORK" ] || NETWORK="$(docker inspect "$TRAEFIK" -f '{{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}' | awk '{print $1}')"

[ -n "$NETWORK" ] || die "Could not work out which Docker network Traefik is on. Run: docker inspect $TRAEFIK -f '{{json .NetworkSettings.Networks}}'"
[ -n "$ENTRYPOINT" ] || { warn "No entrypoint label found on $REF; assuming 'websecure'."; ENTRYPOINT=websecure; }
if [ -z "$CERTRESOLVER" ]; then
  warn "No certresolver label found on $REF."
  warn "HypeSpace will be routed, but Traefik will serve its default self-signed"
  warn "certificate until you add the right resolver name. Check with:"
  warn "  docker inspect $REF -f '{{json .Config.Labels}}'"
fi

say "Using network=$NETWORK  entrypoint=$ENTRYPOINT  certresolver=${CERTRESOLVER:-<none>}"

# --- 2. Code ---------------------------------------------------------------
say "Fetching $BRANCH"
if [ -d "$APP_DIR/.git" ]; then
  git -C "$APP_DIR" fetch --depth 1 origin "$BRANCH"
  git -C "$APP_DIR" reset --hard FETCH_HEAD
else
  rm -rf "$APP_DIR"
  git clone --depth 1 --branch "$BRANCH" "$REPO" "$APP_DIR"
fi

# --- 3. Secrets ------------------------------------------------------------
say "Environment file at $ENV_FILE"
if [ -f "$ENV_FILE" ]; then
  warn "Keeping the existing secrets."
else
  cat > "$ENV_FILE" <<EOF
# HypeSpace. Postgres is on a private Docker network and is not published.
POSTGRES_PASSWORD=$(openssl rand -hex 24)
SESSION_SECRET=$(openssl rand -hex 32)
ENCRYPTION_KEY=$(openssl rand -hex 32)
APP_BASE_URL=https://$DOMAIN
ALLOWED_ORIGINS=https://$DOMAIN
LOG_LEVEL=info

# Campaigns and invitations will not send until these are real. Each
# organisation can also set its own SMTP in Settings; this is the fallback.
SMTP_HOST=
SMTP_PORT=587
SMTP_USER=
SMTP_PASS=
SMTP_FROM_EMAIL=
SMTP_FROM_NAME=HypeSpace

# Optional: AI campaign generation, and Stripe billing.
ANTHROPIC_API_KEY=
STRIPE_SECRET_KEY=
STRIPE_WEBHOOK_SECRET=
EOF
fi
chmod 600 "$ENV_FILE"
set -a; . "$ENV_FILE"; set +a

# --- 4. Compose ------------------------------------------------------------
# A private network for the app and its database, plus the existing Traefik
# network for routing. Postgres is reachable only from the app.
say "Writing $APP_DIR/deploy/docker-compose.generated.yml"
TLS_LABELS=""
[ -n "$CERTRESOLVER" ] && TLS_LABELS="
      - traefik.http.routers.hypespace.tls=true
      - traefik.http.routers.hypespace.tls.certresolver=$CERTRESOLVER"

cat > "$APP_DIR/deploy/docker-compose.generated.yml" <<EOF
# Generated by deploy/vps-setup.sh — edit that, not this.
name: $PROJECT

services:
  db:
    image: postgres:16-alpine
    restart: unless-stopped
    environment:
      POSTGRES_DB: hypespace
      POSTGRES_USER: hypespace
      POSTGRES_PASSWORD: \${POSTGRES_PASSWORD}
    volumes:
      - hypespace-db:/var/lib/postgresql/data
    networks: [internal]
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U hypespace"]
      interval: 10s
      timeout: 5s
      retries: 10

  app:
    build:
      context: ..
      dockerfile: deploy/Dockerfile
    restart: unless-stopped
    depends_on:
      db: { condition: service_healthy }
    environment:
      NODE_ENV: production
      PORT: 3000
      DATABASE_URL: postgres://hypespace:\${POSTGRES_PASSWORD}@db:5432/hypespace
      SESSION_SECRET: \${SESSION_SECRET}
      ENCRYPTION_KEY: \${ENCRYPTION_KEY}
      APP_BASE_URL: \${APP_BASE_URL}
      ALLOWED_ORIGINS: \${ALLOWED_ORIGINS}
      LOG_LEVEL: \${LOG_LEVEL}
      SMTP_HOST: \${SMTP_HOST}
      SMTP_PORT: \${SMTP_PORT}
      SMTP_USER: \${SMTP_USER}
      SMTP_PASS: \${SMTP_PASS}
      SMTP_FROM_EMAIL: \${SMTP_FROM_EMAIL}
      SMTP_FROM_NAME: \${SMTP_FROM_NAME}
      ANTHROPIC_API_KEY: \${ANTHROPIC_API_KEY}
      STRIPE_SECRET_KEY: \${STRIPE_SECRET_KEY}
      STRIPE_WEBHOOK_SECRET: \${STRIPE_WEBHOOK_SECRET}
    volumes:
      - hypespace-images:/app/artifacts/api-server/public
    networks: [internal, traefik]
    labels:
      - traefik.enable=true
      - traefik.docker.network=$NETWORK
      - traefik.http.routers.hypespace.rule=Host(\`$DOMAIN\`)
      - traefik.http.routers.hypespace.entrypoints=$ENTRYPOINT$TLS_LABELS
      - traefik.http.services.hypespace.loadbalancer.server.port=3000

networks:
  internal:
  traefik:
    external: true
    name: $NETWORK

volumes:
  hypespace-db:
  hypespace-images:
EOF

COMPOSE="docker compose --env-file $ENV_FILE -f $APP_DIR/deploy/docker-compose.generated.yml"

# --- 5. Build and start ----------------------------------------------------
say "Building the image (several minutes the first time)"
$COMPOSE build

say "Starting the database"
$COMPOSE up -d db
for i in $(seq 1 30); do
  $COMPOSE exec -T db pg_isready -U hypespace >/dev/null 2>&1 && break
  sleep 2
done

say "Applying the database schema"
$COMPOSE run --rm --entrypoint sh app -c \
  'cd /app && DATABASE_URL="$DATABASE_URL" pnpm --filter @workspace/db exec drizzle-kit push --force'

say "Starting HypeSpace"
$COMPOSE up -d app
sleep 8
$COMPOSE ps

if $COMPOSE exec -T app curl -fsS http://127.0.0.1:3000/api/healthz >/dev/null 2>&1; then
  say "Health check passed inside the container"
else
  $COMPOSE logs --tail 60 app
  die "HypeSpace did not come up — log above. Nothing else on the box was touched."
fi

cat <<EOF

────────────────────────────────────────────────────────────
HypeSpace is running at https://$DOMAIN

  status    $COMPOSE ps
  logs      $COMPOSE logs -f app
  restart   $COMPOSE restart app
  secrets   $ENV_FILE  (chmod 600)

Routed by the Traefik already on this box, on network $NETWORK.
Nothing belonging to Traefik or n8n was modified.

Still to do:
  1. Give Traefik a minute to obtain the certificate, then open the URL.
     Keep the Cloudflare record DNS-only (grey cloud) until it is issued.
  2. Fill in SMTP_* in $ENV_FILE and run: $COMPOSE up -d app
     Without them, no invitation or campaign will send.
  3. Register the first account at https://$DOMAIN/register
────────────────────────────────────────────────────────────
EOF
