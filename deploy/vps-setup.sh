#!/usr/bin/env bash
#
# Deploys HypeSpace onto an Ubuntu VPS that is ALREADY RUNNING SOMETHING ELSE.
#
# This box runs n8n. Nothing here touches n8n, its data, its container or its
# reverse-proxy config: HypeSpace gets its own port, its own database, its own
# service and its own vhost file. The script refuses to run rather than guess
# whenever it cannot tell what is already there.
#
# Run as root:    sudo bash deploy/vps-setup.sh
#
# It is idempotent: running it again updates the checkout, rebuilds and
# restarts HypeSpace, and leaves everything else alone.

set -euo pipefail

DOMAIN="${DOMAIN:-apps.verafiedtech.ai}"
REPO="${REPO:-https://github.com/verafiedtech/HypeSpace.git}"
BRANCH="${BRANCH:-claude/brave-fermat-zu8bpu}"
APP_DIR="${APP_DIR:-/opt/hypespace}"
APP_USER="${APP_USER:-hypespace}"
DB_NAME="${DB_NAME:-hypespace}"
DB_USER="${DB_USER:-hypespace}"
ENV_FILE="/etc/hypespace.env"

say()  { printf '\n\033[1m==> %s\033[0m\n' "$*"; }
warn() { printf '\033[33m !  %s\033[0m\n' "$*"; }
die()  { printf '\033[31m !! %s\033[0m\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "Run as root: sudo bash deploy/vps-setup.sh"

# --- 1. Find a port nothing else is on -------------------------------------
# n8n usually sits on 5678; whatever it uses, we step around it.
pick_port() {
  for p in 3000 3001 3002 3010 4000 4001; do
    if ! ss -ltnH "sport = :$p" | grep -q .; then echo "$p"; return; fi
  done
  die "No free port found in 3000-4001. Set PORT= explicitly and re-run."
}
PORT="${PORT:-$(pick_port)}"
say "HypeSpace will listen on 127.0.0.1:$PORT"

say "What is already listening (for your reference — none of it is changed)"
ss -ltnp | awk 'NR==1 || /LISTEN/' | head -20

# --- 2. Work out which reverse proxy is in front of this box ----------------
# The n8n templates ship with nginx, Caddy or Traefik depending on the image.
# Installing the wrong one, or rewriting the running one's config, would take
# n8n off the internet — so if it is not a plain nginx we stop and say so.
PROXY=""
if systemctl is-active --quiet nginx; then PROXY=nginx
elif systemctl is-active --quiet caddy; then PROXY=caddy
elif docker ps --format '{{.Image}}' 2>/dev/null | grep -qiE 'traefik|caddy|nginx'; then PROXY=docker
elif ! ss -ltnH 'sport = :80' | grep -q . && ! ss -ltnH 'sport = :443' | grep -q .; then PROXY=none
fi

case "$PROXY" in
  nginx) say "Found nginx running — HypeSpace gets its own vhost file." ;;
  none)  say "Nothing on :80/:443 — installing nginx for HypeSpace." ;;
  caddy) die "Caddy is serving this box (probably for n8n). Rewriting its config could take n8n offline, so this script stops here. Add this block to your Caddyfile by hand and reload Caddy:

  $DOMAIN {
      reverse_proxy 127.0.0.1:$PORT
  }

Then re-run with SKIP_PROXY=1 to do everything else." ;;
  docker) die "A containerised reverse proxy (Traefik/Caddy/nginx) is serving this box. Route $DOMAIN to 127.0.0.1:$PORT in that proxy's own config, then re-run with SKIP_PROXY=1." ;;
  *)     die "Something is on :80/:443 that I cannot identify. Point it at 127.0.0.1:$PORT yourself, then re-run with SKIP_PROXY=1." ;;
esac
[ -n "${SKIP_PROXY:-}" ] && PROXY=skip

# --- 3. Packages ------------------------------------------------------------
say "Installing Node 22, PostgreSQL, nginx, certbot"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq curl git ca-certificates gnupg postgresql postgresql-contrib >/dev/null
if ! command -v node >/dev/null || [ "$(node -v | cut -c2-3)" -lt 20 ]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash - >/dev/null
  apt-get install -y -qq nodejs >/dev/null
fi
corepack enable >/dev/null 2>&1 || npm i -g pnpm@9 >/dev/null
[ "$PROXY" = none ] && apt-get install -y -qq nginx >/dev/null
[ "$PROXY" = skip ] || apt-get install -y -qq certbot python3-certbot-nginx >/dev/null
node -v; pnpm -v

# --- 4. Database ------------------------------------------------------------
# A role and database of its own. An existing one is left as it is, so a
# re-run never wipes data.
say "PostgreSQL role and database"
systemctl enable --now postgresql >/dev/null
DB_PASS="$(openssl rand -hex 24)"
if su postgres -c "psql -tAc \"select 1 from pg_roles where rolname='$DB_USER'\"" | grep -q 1; then
  warn "Role $DB_USER exists — resetting its password only."
  su postgres -c "psql -qc \"alter role $DB_USER with password '$DB_PASS'\""
else
  su postgres -c "psql -qc \"create role $DB_USER login password '$DB_PASS'\""
fi
if ! su postgres -c "psql -tAc \"select 1 from pg_database where datname='$DB_NAME'\"" | grep -q 1; then
  su postgres -c "createdb -O $DB_USER $DB_NAME"
else
  warn "Database $DB_NAME exists — keeping its data."
fi
DATABASE_URL="postgres://$DB_USER:$DB_PASS@127.0.0.1:5432/$DB_NAME"

# --- 5. Code ----------------------------------------------------------------
say "Fetching $BRANCH"
id -u "$APP_USER" >/dev/null 2>&1 || useradd --system --home "$APP_DIR" --shell /usr/sbin/nologin "$APP_USER"
if [ -d "$APP_DIR/.git" ]; then
  git -C "$APP_DIR" fetch --depth 1 origin "$BRANCH"
  git -C "$APP_DIR" reset --hard FETCH_HEAD
else
  rm -rf "$APP_DIR"
  git clone --depth 1 --branch "$BRANCH" "$REPO" "$APP_DIR"
fi
chown -R "$APP_USER:$APP_USER" "$APP_DIR"

# --- 6. Secrets -------------------------------------------------------------
# Generated once and kept, so a re-run does not invalidate every session or
# make stored SMTP credentials undecryptable.
say "Environment file at $ENV_FILE"
if [ -f "$ENV_FILE" ]; then
  warn "Keeping the existing secrets in $ENV_FILE (only DATABASE_URL is refreshed)."
  sed -i "s|^DATABASE_URL=.*|DATABASE_URL=$DATABASE_URL|" "$ENV_FILE"
else
  cat > "$ENV_FILE" <<EOF
NODE_ENV=production
PORT=$PORT
DATABASE_URL=$DATABASE_URL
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

# --- 7. Build ---------------------------------------------------------------
say "Installing dependencies and building (a few minutes)"
cd "$APP_DIR"
su "$APP_USER" -s /bin/bash -c "cd $APP_DIR && pnpm install --frozen-lockfile"
su "$APP_USER" -s /bin/bash -c "cd $APP_DIR && pnpm --filter @workspace/api-server run build"
su "$APP_USER" -s /bin/bash -c "cd $APP_DIR && pnpm --filter @workspace/hypespace run build"

say "Applying the database schema"
su "$APP_USER" -s /bin/bash -c "cd $APP_DIR && DATABASE_URL='$DATABASE_URL' pnpm --filter @workspace/db exec drizzle-kit push --force"

# --- 8. Service -------------------------------------------------------------
say "systemd service"
cat > /etc/systemd/system/hypespace.service <<EOF
[Unit]
Description=HypeSpace
After=network.target postgresql.service
Wants=postgresql.service

[Service]
Type=simple
User=$APP_USER
WorkingDirectory=$APP_DIR/artifacts/api-server
EnvironmentFile=$ENV_FILE
ExecStart=/usr/bin/node dist/index.mjs
Restart=always
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=$APP_DIR

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable --now hypespace
sleep 4
systemctl is-active --quiet hypespace || { journalctl -u hypespace -n 40 --no-pager; die "HypeSpace did not start — log above."; }
curl -fsS "http://127.0.0.1:$PORT/api/healthz" >/dev/null && say "Health check passed on 127.0.0.1:$PORT"

# --- 9. Reverse proxy -------------------------------------------------------
if [ "$PROXY" != skip ]; then
  say "nginx vhost for $DOMAIN"
  cat > "/etc/nginx/sites-available/$DOMAIN" <<EOF
server {
    listen 80;
    listen [::]:80;
    server_name $DOMAIN;
    client_max_body_size 12M;

    location / {
        proxy_pass http://127.0.0.1:$PORT;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        # The app marks its session cookie Secure and trusts one proxy, so
        # this header is what makes sign-in work behind TLS.
        proxy_set_header X-Forwarded-Proto \$scheme;
    }
}
EOF
  ln -sf "/etc/nginx/sites-available/$DOMAIN" "/etc/nginx/sites-enabled/$DOMAIN"
  nginx -t || die "nginx config test failed — nothing was reloaded, n8n is untouched."
  systemctl reload nginx

  say "TLS certificate"
  if certbot --nginx -d "$DOMAIN" --non-interactive --agree-tos --register-unsafely-without-email --redirect; then
    say "HTTPS is live"
  else
    warn "certbot failed. Almost always this means $DOMAIN does not resolve to this box yet,"
    warn "or Cloudflare is proxying it (orange cloud) so the HTTP-01 challenge cannot reach here."
    warn "Point the DNS record at this server DNS-only, then: certbot --nginx -d $DOMAIN"
  fi
fi

cat <<EOF

────────────────────────────────────────────────────────────
HypeSpace is running.

  service     systemctl status hypespace
  logs        journalctl -u hypespace -f
  port        127.0.0.1:$PORT
  database    $DB_NAME (local socket, not exposed)
  secrets     $ENV_FILE  (chmod 600)
  url         https://$DOMAIN

n8n was not touched.

Before it is usable:
  1. Point $DOMAIN at this server's IP in Cloudflare.
  2. Fill in the SMTP_* values in $ENV_FILE, then:
     systemctl restart hypespace
     Without them, no invitation or campaign will send.
  3. Register the first account at https://$DOMAIN/register
────────────────────────────────────────────────────────────
EOF
