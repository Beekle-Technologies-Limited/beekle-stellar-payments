#!/usr/bin/env bash
# First-time Contabo staging bootstrap for beekle-stellar-payments.
# Run on the Contabo host after the app tree is at /opt/beekle-stellar-payments.
set -euo pipefail

APP_DIR=${APP_DIR:-/opt/beekle-stellar-payments}
ENV_DIR=/etc/beekle-stellar
ENV_FILE=$ENV_DIR/sandbox.env
DOMAIN=stellar-sandbox.beekle.io

install -d -m 700 "$ENV_DIR"

if [[ ! -f $ENV_FILE ]]; then
  install -m 600 "$APP_DIR/deploy/sandbox.env.example" "$ENV_FILE"
  WEBHOOK_KEY=$(openssl rand -base64 32)
  ADMIN=$(openssl rand -hex 24)
  DB_PASS=$(openssl rand -hex 16)
  ROOT_PASS=$(openssl rand -hex 16)
  python3 - <<PY
from pathlib import Path
path = Path("$ENV_FILE")
text = path.read_text()
replacements = {
    "PUBLIC_BASE_URL=https://stellar-sandbox.example.com": "PUBLIC_BASE_URL=https://$DOMAIN",
    "MYSQL_PASSWORD=": "MYSQL_PASSWORD=$DB_PASS",
    "MYSQL_ROOT_PASSWORD=": "MYSQL_ROOT_PASSWORD=$ROOT_PASS",
    "DB_PASSWORD=": "DB_PASSWORD=$DB_PASS",
    "WEBHOOK_ENCRYPTION_KEY=": "WEBHOOK_ENCRYPTION_KEY=$WEBHOOK_KEY",
    "ADMIN_TOKEN=": "ADMIN_TOKEN=$ADMIN",
}
for old, new in replacements.items():
    if old not in text:
        raise SystemExit(f"missing placeholder: {old}")
    text = text.replace(old, new, 1)
# Keep DFNS / MoneyGram blocks commented until credentials exist.
path.write_text(text)
print("wrote", path)
print("ADMIN_TOKEN=" + "$ADMIN")
PY
else
  echo "keeping existing $ENV_FILE"
fi

# Ensure compose uses localhost-bound 4320 and public URL
grep -q 'PORT: "4320"' "$APP_DIR/docker-compose.sandbox.yml"

cp "$APP_DIR/deploy/nginx-stellar-sandbox.beekle.io.conf" /etc/nginx/sites-available/$DOMAIN
ln -sfn /etc/nginx/sites-available/$DOMAIN /etc/nginx/sites-enabled/$DOMAIN
nginx -t
systemctl reload nginx

cd "$APP_DIR"
docker compose -f docker-compose.sandbox.yml up -d --build

echo "waiting for health..."
for i in $(seq 1 60); do
  if curl -fsS "http://127.0.0.1:4320/health" >/tmp/beekle-stellar-health.json; then
    cat /tmp/beekle-stellar-health.json
    echo
    break
  fi
  sleep 2
done

if command -v certbot >/dev/null 2>&1; then
  certbot --nginx -d "$DOMAIN" --non-interactive --agree-tos --register-unsafely-without-email --redirect || true
fi

echo "Done. Public health: https://$DOMAIN/health"
echo "Admin token is in $ENV_FILE (ADMIN_TOKEN)."
