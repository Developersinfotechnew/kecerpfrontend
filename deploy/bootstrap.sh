#!/usr/bin/env bash
# ============================================================================
# KEC ERP — single-instance AWS deploy (EC2, t2.micro class is fine)
#
# Runs on a fresh Ubuntu 22.04/24.04 instance. Installs and wires:
#   Node 22 · MongoDB (single-node replica set "rs0", loopback only)
#   Redis · Caddy (HTTPS front) · the Nest backend on :4000 · Next on :3000
#
# Same-origin: Caddy -> Next (:3000); Next's rewrites proxy /api -> :4000.
# The httpOnly refresh cookie keeps working because the browser sees ONE
# origin — no code changes.
#
# Usage (as root or via sudo):
#   DOMAIN=erp.example.com BUCKET=kec-erp-backups BACKEND_REPO=<git url> \
#   [FRONTEND_REPO=<git url>] [RESTORE=1] [EXPORT_URI='mongodb+srv://…'] \
#   ./bootstrap.sh
#
#   DOMAIN         public DNS name; leave empty for plain http://<ip>
#   BUCKET         S3 bucket for nightly mongo dumps; empty = skip S3 step
#   RESTORE=1      before starting, restore a mongodump from
#                  s3://$BUCKET/mongo/restore/kec_erp.archive.gz
#   EXPORT_URI     connection string of the CURRENT database (e.g. your
#                  Atlas cluster). The script pulls a mongodump from it,
#                  copies it to S3 and restores it locally. Passed at run
#                  time, so the credentials are never committed anywhere.
# ============================================================================
set -euo pipefail

DOMAIN=${DOMAIN:-}
BUCKET=${BUCKET:-}
RESTORE=${RESTORE:-0}
EXPORT_URI=${EXPORT_URI:-}
FRONTEND_REPO=${FRONTEND_REPO:-https://github.com/Developersinfotechnew/kecerpfrontend.git}
BACKEND_REPO=${BACKEND_REPO:-}
[ -n "$BACKEND_REPO" ] || { echo "BACKEND_REPO=<git url of the backend> is required" >&2; exit 1; }
DOMAIN=${DOMAIN} # keep explicit for the Caddyfile

if [ "$(id -u)" -ne 0 ]; then echo "run as root" >&2; exit 1; fi
RELEASE=$(. /etc/os-release && echo "$VERSION_CODENAME")
case "$RELEASE" in jammy|noble) ;; *) echo "expected Ubuntu jammy/noble, got $RELEASE" >&2; exit 1;; esac

# --- 0. swap (t2.micro has 1 GB; Node+Next+Mongo+Redis need headroom) ------
if [ -z "$(swapon --show=NAME)" ]; then
  fallocate -l 2G /swapfile
  chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
  echo 'vm.swappiness=10' >> /etc/sysctl.d/99-kec.conf
  sysctl --system >/dev/null
  echo "created 2G swap"
fi

export DEBIAN_FRONTEND=noninteractive
apt-get -y update
apt-get -y install ca-certificates curl gnupg git lsb-release unzip

# --- 1. Node 22 -------------------------------------------------------------
if ! command -v node >/dev/null; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get -y install nodejs
fi
echo "node: $(node -v)"

# --- 2. MongoDB 8.0 (single-node replica set, loopback only) ---------------
if ! dpkg -s mongodb-org-server >/dev/null 2>&1; then
  curl -fsSL https://www.mongodb.org/static/pgp/server-8.0.asc \
    | gpg --dearmor -o /etc/apt/trusted.gpg.d/mongodb-org-8.0.gpg
  echo "deb [ arch=$(dpkg --print-architecture) signed-by=/etc/apt/trusted.gpg.d/mongodb-org-8.0.gpg ] \
https://repo.mongodb.org/apt/ubuntu ${RELEASE}/mongodb-org/8.0 multiverse" \
    > /etc/apt/sources.list.d/mongodb-org-8.0.list
  apt-get -y update
  apt-get -y install mongodb-org-server mongodb-org-tools
fi
mkdir -p /etc/systemd/system/mongod.service.d
cat > /etc/systemd/system/mongod.service.d/kec.conf <<'EOF'
[Service]
Environment=MONGOD_OPTS=--replSet rs0 --bind_ip 127.0.0.1
ExecStart=
ExecStart=/usr/bin/mongod --config /etc/mongod.conf ${MONGOD_OPTS}
EOF
systemctl daemon-reload
systemctl enable --now mongod
# initiate the single-node replica set on first boot only
if [ -z "$(mongosh --quiet --eval 'try { rs.status().ok } catch (e) { 0 }' 2>/dev/null || true)" ] \
   && ! mongosh --quiet --eval 'rs.status()' >/dev/null 2>&1; then
  mongosh --quiet --eval 'rs.initiate({ _id: "rs0", members: [ { _id: 0, host: "127.0.0.1:27017" } ] })' >/dev/null
  sleep 5
fi
echo "mongo: $(mongosh --quiet --eval 'rs.status().myState' 2>/dev/null || echo starting)"

# --- 3. Redis (loopback only; default distro unit is fine) -----------------
apt-get -y install redis-server
systemctl enable --now redis-server

# --- 4. Caddy (automatic HTTPS for $DOMAIN) ---------------------------------
if ! command -v caddy >/dev/null; then
  if [ "$RELEASE" = "jammy" ]; then
    curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' \
      | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
    echo "deb [signed-by=/usr/share/keyrings/caddy-stable-archive-keyring.gpg] \
https://dl.cloudsmith.io/public/caddy/stable/deb-amd64 $(lsb_release -cs) main" \
      > /etc/apt/sources.list.d/caddy-stable.list
    apt-get -y update && apt-get -y install caddy
  else
    curl -fsSL https://caddyserver.com/api/install.sh | bash -s -- --yes --pkg-manager apt-get
  fi
fi

# --- 5. app code -----------------------------------------------------------
useradd -m -s /bin/bash kec || true
mkdir -p /opt/kec/env /opt/kec/secrets /opt/kec/backups /var/backups/kec-mongo

clone() { # <dir> <repo>
  local dir=$1 repo=$2
  if [ -d "$dir/.git" ]; then git -C "$dir" fetch --all && git -C "$dir" reset --hard origin/main || git -C "$dir" reset --hard origin/master; else
    git clone --depth 1 "$repo" "$dir"
  fi
}
clone /opt/kec/frontend "$FRONTEND_REPO"
clone /opt/kec/backend  "$BACKEND_REPO"

# --- 6. env files ----------------------------------------------------------
# JWT secrets generated once; persisted so re-runs of bootstrap keep them.
[ -f /opt/kec/secrets/jwt.env ] || {
  A=$(openssl rand -hex 32); B=$(openssl rand -hex 32)
  printf 'JWT_ACCESS_SECRET=%s\nJWT_REFRESH_SECRET=%s\n' "$A" "$B" > /opt/kec/secrets/jwt.env
  chmod 600 /opt/kec/secrets/jwt.env
}
CORS=$([ -n "$DOMAIN" ] && echo "https://$DOMAIN" || echo "http://$(curl -fsSL http://169.254.169.254/latest/meta-data/public-ipv4 2>/dev/null || echo localhost)")

cat > /opt/kec/env/backend.env <<EOF
NODE_ENV=production
PORT=4000
MONGO_URI=mongodb://127.0.0.1:27017/kec_erp?replicaSet=rs0
REDIS_URL=redis://127.0.0.1:6379
CORS_ORIGIN=${CORS}
BCRYPT_ROUNDS=12
SEED_DEMO_USERS=0
EOF
cat /opt/kec/secrets/jwt.env >> /opt/kec/env/backend.env
chmod 600 /opt/kec/env/backend.env

cat > /opt/kec/env/frontend.env <<'EOF'
API_INTERNAL_URL=http://127.0.0.1:4000
EOF

# --- 7. build ---------------------------------------------------------------
echo "building backend..."
cd /opt/kec/backend
npm ci --no-audit --no-fund
npm run build

echo "building frontend..."
cd /opt/kec/frontend
npm ci --no-audit --no-fund
API_INTERNAL_URL=http://127.0.0.1:4000 npx next build

# --- 8. migrate/restore data ----------------------------------------------
# Two sources, in priority order:
#   EXPORT_URI  pull a live dump from the current database (your Atlas) —
#               the migration path.
#   RESTORE=1   pull a dump previously stored in S3 — the re-creation path.
if [ -n "$EXPORT_URI" ]; then
  F=/var/backups/kec-mongo/initial.archive.gz
  echo "pulling mongodump from the source database..."
  mongodump --uri "$EXPORT_URI" --archive="$F" --gzip
  if [ -n "$BUCKET" ]; then
    aws s3 cp "$F" "s3://$BUCKET/mongo/restore/kec_erp.archive.gz"
    echo "stored the migration dump at s3://$BUCKET/mongo/restore/"
  fi
  mongorestore --archive="$F" --gzip
  echo "restored the source database locally"
elif [ "$RESTORE" = "1" ]; then
  [ -n "$BUCKET" ] || { echo "RESTORE=1 needs BUCKET set" >&2; exit 1; }
  F=/var/backups/kec-mongo/restore.archive.gz
  aws s3 cp "s3://$BUCKET/mongo/restore/kec_erp.archive.gz" "$F"
  mongorestore --archive="$F" --gzip
  echo "restored mongodump from s3://$BUCKET"
fi

# --- 9. systemd units for the two apps ------------------------------------
cat > /etc/systemd/system/kec-backend.service <<'EOF'
[Unit]
Description=KEC ERP backend (Nest)
After=network-online.target mongod.service redis-server.service
Wants=mongod.service redis-server.service

[Service]
User=kec
WorkingDirectory=/opt/kec/backend
EnvironmentFile=/opt/kec/env/backend.env
ExecStart=/usr/bin/node dist/server.js
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
EOF

cat > /etc/systemd/system/kec-frontend.service <<'EOF'
[Unit]
Description=KEC ERP frontend (Next)
After=network-online.target kec-backend.service

[Service]
User=kec
WorkingDirectory=/opt/kec/frontend
EnvironmentFile=/opt/kec/env/frontend.env
Environment=HOSTNAME=127.0.0.1
ExecStart=/opt/kec/frontend/node_modules/.bin/next start -p 3000
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable kec-backend kec-frontend

# --- 10. Caddyfile ---------------------------------------------------------
if [ -n "$DOMAIN" ]; then
  echo "$DOMAIN" > /etc/caddy/domain
  cat > /etc/caddy/Caddyfile <<EOF
$DOMAIN {
    reverse_proxy 127.0.0.1:3000
}
EOF
else
  cat > /etc/caddy/Caddyfile <<'EOF'
:80 {
    reverse_proxy 127.0.0.1:3000
}
EOF
fi
systemctl enable --now caddy

# --- 11. nightly mongo backup (local + optional S3, 30-day retention) ------
cat > /opt/kec/backup.sh <<EOF
#!/usr/bin/env bash
set -euo pipefail
BUCKET="${BUCKET}"
D=\$(date +%F)
OUT=/var/backups/kec-mongo/\$D
mkdir -p "\$OUT"
mongodump --archive="\$OUT/kec_erp.archive.gz" --gzip
if [ -n "\${BUCKET}" ]; then
  aws s3 cp "\$OUT/kec_erp.archive.gz" "s3://\${BUCKET}/mongo/\$D/kec_erp.archive.gz" --only-show-errors
fi
find /var/backups/kec-mongo -maxdepth 1 -mindepth 1 -type d -mtime +30 -exec rm -rf {} +
echo "\$(date -Iseconds) backup done"
EOF
chmod +x /opt/kec/backup.sh
(crontab -l 2>/dev/null | grep -v '/opt/kec/backup.sh'; echo '10 2 * * * /opt/kec/backup.sh >> /var/log/kec-backup.log 2>&1') | crontab -

# --- 12. firewall ----------------------------------------------------------
ufw allow OpenSSH
ufw allow 80/tcp
ufw allow 443/tcp
ufw --force enable

# --- 13. start the apps ----------------------------------------------------
systemctl start kec-backend kec-frontend
sleep 3

echo
echo "============================================================"
echo " KEC ERP deployed on $(hostname -i 2>/dev/null || echo <ip>)"
echo   "MongoDB : loopback only, replica set rs0, $(mongosh --quiet --eval 'rs.status().myState' 2>/dev/null)"
echo   "Backend : http://127.0.0.1:4000 (systemd: kec-backend)"
echo   "Frontend: http://127.0.0.1:3000 (systemd: kec-frontend)"
echo   "Caddy   : ${DOMAIN:+https://$DOMAIN}"
echo   "CORS_ORIGIN=$CORS"
echo   "Backup  : nightly 02:10 -> /var/backups/kec-mongo $( [ -n "$BUCKET" ] && echo "+ s3://$BUCKET/mongo/" )"
echo
echo " NEXT STEPS"
echo   "1. Verify:  curl -sI http://127.0.0.1:3000/   and  systemctl status kec-backend kec-frontend"
echo   "2. Point your DNS 'A' record at the instance's PUBLIC IP, then"
echo   "   'systemctl reload caddy' — certbot/Caddy will provision the cert."
echo   "3. Add an EBS auto-snapshot schedule (7 days) from the EC2 console"
echo   "   for the data volume (second backup layer alongside the S3 dumps)."
echo "============================================================"
