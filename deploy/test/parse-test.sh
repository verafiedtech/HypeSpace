# Exercises the discovery expressions from deploy/vps-setup.sh against the
# shapes a real Traefik install takes.
pass=0; fail=0
check() { if [ "$2" = "$3" ]; then pass=$((pass+1)); echo "  ok   $1 -> '$2'"; else fail=$((fail+1)); echo "  FAIL $1 -> got '$2' want '$3'"; fi; }

ep_from_args() { printf '%s' "$1" | tr ' ' '\n' \
  | sed -n 's/^--*entry[Pp]oints\.\([a-zA-Z0-9_-]*\)\.address=:*443.*/\1/p' | head -1; }
cr_from_args() { printf '%s' "$1" | tr ' ' '\n' \
  | sed -n 's/^--*certificatesresolvers\.\([a-zA-Z0-9_-]*\)\.acme.*/\1/p' | head -1; }
ep_from_labels() { printf '%s' "$1" | sed -n 's/.*entrypoints=\([a-zA-Z0-9_-]*\).*/\1/p' | head -1; }
cr_from_labels() { printf '%s' "$1" | sed -n 's/.*certresolver=\([a-zA-Z0-9_-]*\).*/\1/p' | head -1; }

echo "1. Traefik v2/v3 command-line flags"
A='--providers.docker --entrypoints.web.address=:80 --entrypoints.websecure.address=:443 --certificatesresolvers.mytlschallenge.acme.email=a@b.c --certificatesresolvers.mytlschallenge.acme.storage=/letsencrypt/acme.json'
check "entrypoint" "$(ep_from_args "$A")" "websecure"
check "certresolver" "$(cr_from_args "$A")" "mytlschallenge"

echo "2. Hostinger n8n image naming (entrypoint 'https', resolver 'le')"
B='--entrypoints.http.address=:80 --entrypoints.https.address=:443 --certificatesresolvers.le.acme.tlschallenge=true'
check "entrypoint" "$(ep_from_args "$B")" "https"
check "certresolver" "$(cr_from_args "$B")" "le"

echo "3. camelCase entryPoints, quoted address"
C='--entryPoints.websecure.address=:443 --certificatesresolvers.default.acme.httpchallenge=true'
check "entrypoint" "$(ep_from_args "$C")" "websecure"
check "certresolver" "$(cr_from_args "$C")" "default"

echo "4. Labels on an already-routed service"
L='traefik.enable=true
traefik.http.routers.n8n.rule=Host(`n8n.example.com`)
traefik.http.routers.n8n.entrypoints=websecure
traefik.http.routers.n8n.tls.certresolver=mytlschallenge'
check "entrypoint" "$(ep_from_labels "$L")" "websecure"
check "certresolver" "$(cr_from_labels "$L")" "mytlschallenge"

echo "5. No ACME configured at all (must come back empty, not garbage)"
D='--providers.docker --entrypoints.websecure.address=:443'
check "certresolver" "$(cr_from_args "$D")" ""

echo "6. Only :80 defined — no HTTPS entrypoint to find"
E='--entrypoints.web.address=:80'
check "entrypoint" "$(ep_from_args "$E")" ""

echo
echo "passed=$pass failed=$fail"
[ "$fail" -eq 0 ]
