#!/usr/bin/env bash
# ============================================================================
# KEC ERP — single-instance AWS deploy
# Works on Amazon Linux 2023 (dnf) and Ubuntu 22.04/24.04 (apt).
#
# Installs and wires up, on the box:
#   Node 22 · MongoDB 8 (single-node replica set "rs0", loopback only)
#   Redis · the Nest backend on :4000 · the Next frontend
#
# No DOMAIN  -> the frontend binds :80 directly (plain http://<instance IP>).
# DOMAIN set -> Caddy fronts :3000 with automatic HTTPS.
#
# Usage (as root / via sudo):
#   BACKEND_REPO=<git url> [EXPORT_URI='mongodb+srv://…'] [BUCKET=<s3 bucket>] \
#   [DOMAIN=erp.example.com] [FRONTEND_REPO=<git url>] \
#   [SOURCE_DB=kec_erp_dev] [DEST_DB=kec_erp] [RESTORE=1] ./bootstrap.sh
#
#   BACKEND_REPO  git URL of the NestJS backend (required)
#   EXPORT_URI    connection string of the CURRENT database (e.g. Atlas).
#                 A mongodump is pulled from it, optionally stored in S3,
#                 and restored into the local replica set. Passed at run
#                 time so the credentials are never committed anywhere.
#   BUCKET        S3 bucket for the nightly dumps; empty = local only
#   RESTORE=1     instead of EXPORT_URI, pull a previous dump from
#                 s3://$BUCKET/mongo/restore/kec_erp.archive.gz
#   SOURCE_DB / DEST_DB  namespace remap for the migration dump
# ============================================================================
set -euo pipefail

BACKEND_REPO=${BACKEND_REPO:-}
FRONTEND_REPO=${FRONTEND_REPO:-https://github.com/Developersinfotechnew/kecerpfrontend.git}
BUCKET=${BUCKET:-}
DOMAIN=${DOMAIN:-}
EXPORT_URI=${EXPORT_URI:-}
RESTORE=${RESTORE:-0}
# The source DB lives under one name, the app reads under another: the
# restore remaps <SOURCE_DB>.<coll> -> <DEST_DB>.<coll> so the backend's
# MONGO_URI always resolves.
SOURCE_DB=${SOURCE_DB:-kec_erp_dev}
DEST_DB=${DEST_DB:-kec_erp}

[ -n "$BACKEND_REPO" ] || { echo "BACKEND_REPO=<git url of the backend> is required" >&2; exit 1; }
[ "$(id -u)" = 0 ] || { echo "run as root" >&2; exit 1; }

# --- distro detection --------------------------------------------------------
# The MongoDB 8 and Node 22 apt repos publish only for LTS releases. On a
# non-LTS codename (resolute = 26.04) we pin to noble — a later-LTS with a
# superset of the runtime libraries — so the packages resolve.
APT_CODENAME=""
if [ -r /.amzn ]; then
  DISTRO=dnf
elif [ -r /etc/debian_version ]; then
  . /etc/os-release
  case "$ID" in
    ubuntu)
      DISTRO=apt
      APT_CODENAME="${VERSION_CODENAME:-noble}"
      [ "$APT_CODENAME" = resolute ] && APT_CODENAME=noble
      ;;
    *)
      echo "only Amazon Linux 2023 or Ubuntu are supported" >&2
      exit 1
      ;;
  esac
else
  echo "unknown distro" >&2; exit 1
fi
[ -n "$APT_CODENAME" ] || APT_CODENAME=noble
echo "distro: $DISTRO${APT_CODENAME:+ (apt codename pinned: $APT_CODENAME)}"

pkg_refresh() { if [ "$DISTRO" = apt ]; then DEBIAN_FRONTEND=noninteractive apt-get -y update; else dnf -q makecache; fi; }
pkg()         { if [ "$DISTRO" = apt ]; then DEBIAN_FRONTEND=noninteractive apt-get -y install "$@"; else dnf -y -q install "$@"; fi; }

# --- 0. swap (t2.micro/t3.micro have 1–2 GB; the next build needs headroom) -
if [ -z "$(swapon --show=NAME)" ]; then
  fallocate -l 2G /swapfile
  chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
  echo 'vm.swappiness=10' > /etc/sysctl.d/99-kec.conf
  sysctl --system >/dev/null
  echo "created 2G swap"
fi

pkg_refresh
pkg ca-certificates curl gnupg git

# --- 1. Node 22 ---------------------------------------------------------------
if ! command -v node >/dev/null 2>&1; then
  if [ "$DISTRO" = apt ]; then
    curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
    pkg nodejs
  else
    curl -fsSL https://rpm.nodesource.com/setup_22.x | bash -
    pkg nodejs
  fi
fi
echo "node: $(node -v)"

# --- 2. MongoDB 8 (single-node replica set, loopback only) -------------------
if ! command -v mongod >/dev/null 2>&1; then
  if [ "$DISTRO" = apt ]; then
    curl -fsSL https://www.mongodb.org/static/pgp/server-8.0.asc \
      | gpg --dearmor -o /etc/apt/trusted.gpg.d/mongodb-org-8.0.gpg
    echo "deb [ arch=$(dpkg --print-architecture) signed-by=/etc/apt/trusted.gpg.d/mongodb-org-8.0.gpg ] \
https://repo.mongodb.org/apt/ubuntu ${APT_CODENAME}/mongodb-org/8.0 multiverse" \
      > /etc/apt/sources.list.d/mongodb-org-8.0.list
    pkg_refresh
    # The shell is mongodb-mongosh on the apt repo (same name on dnf);
    # mongodb-org-tools only carries mongodump/mongorestore.
    pkg mongodb-org-server mongodb-org-tools mongodb-mongosh
  else
    cat > /etc/yum.repos.d/mongodb-org-8.0.repo <<'EOF'
[mongodb-org-8.0]
name=MongoDB
baseurl=https://repo.mongodb.org/yum/amazonlinux/2023/mongodb-org/8.0/x86_64/
gpgcheck=1
gpgkey=https://www.mongodb.org/static/pgp/server-8.0.asc
enabled=1
EOF
    pkg mongodb-org-server mongodb-mongosh mongodb-database-tools
  fi
fi
# Self-heal on re-runs: mongod may already be present (install skipped) but
# mongosh missing.
if ! command -v mongosh >/dev/null 2>&1; then
  pkg mongodb-mongosh
fi
# The stock unit starts mongod with the config file; add the replica set and
# a loopback bind via a drop-in, so mongod never listens on the public NIC.
# Flags are hardcoded on ExecStart (no Environment= indirection — systemd
# does not reliably expand ${MONGOD_OPTS} here, and a literal pass-through
# made mongod refuse to start, surfacing later as ECONNREFUSED on 27017).
mkdir -p /etc/systemd/system/mongod.service.d
cat > /etc/systemd/system/mongod.service.d/kec.conf <<'EOF'
[Service]
ExecStart=
ExecStart=/usr/bin/mongod --config /etc/mongod.conf --replSet rs0 --bind_ip 127.0.0.1
EOF
systemctl daemon-reload
systemctl enable mongod
# Wait until mongod accepts connections on 27017 before rs.initiate — a
# fresh or crashed mongod needs a few seconds, and a connection-refused
# here used to abort the whole bootstrap with no diagnostics.
mongod_up() { mongosh --quiet --eval 'db.adminCommand({ping:1}).ok' >/dev/null 2>&1; }
systemctl start mongod || true
for _ in $(seq 1 60); do
  mongod_up && break
  sleep 1
done
if ! mongod_up; then
  echo "ERROR: mongod is not accepting connections on 127.0.0.1:27017 after 60s." >&2
  echo "---- systemctl status mongod ----"; systemctl status mongod --no-pager -l || true
  echo "---- mongod.log (last 30 lines) ----"; tail -30 /var/log/mongodb/mongod.log 2>/dev/null || journalctl -u mongod -n 30 --no-pager
  exit 1
fi
# Initiate the single-node cluster only when it is not one yet.
if ! mongosh --quiet --eval 'rs.status().ok' >/dev/null 2>&1; then
  mongosh --quiet --eval 'rs.initiate({ _id: "rs0", members: [ { _id: 0, host: "127.0.0.1:27017" } ] })' >/dev/null
  for _ in $(seq 1 30); do
    mongosh --quiet --eval 'rs.status().ok' >/dev/null 2>&1 && break
    sleep 1
  done
fi
echo "mongo: $(mongosh --quiet --eval 'rs.status().myState' 2>/dev/null || echo 'still starting')"

# --- 3. Redis (loopback only; the distro unit already binds 127.0.0.1) -------
if ! command -v redis-server >/dev/null 2>&1; then
  if [ "$DISTRO" = apt ]; then pkg redis-server; else pkg redis; fi
fi
if [ "$DISTRO" = apt ]; then
  systemctl enable --now redis-server
else
  systemctl enable --now redis
fi

# --- 4. Caddy, only when a public name is given ------------------------------
if [ -n "$DOMAIN" ]; then
  if ! command -v caddy >/dev/null 2>&1; then
    if [ "$DISTRO" = apt ]; then
      curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' \
        | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
      echo "deb [signed-by=/usr/share/keyrings/caddy-stable-archive-keyring.gpg] \
https://dl.cloudsmith.io/public/caddy/stable/deb-amd64 ${APT_CODENAME:-noble} main" \
        > /etc/apt/sources.list.d/caddy-stable.list
      pkg_refresh
      pkg caddy
    else
      curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' \
        | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
      cat > /etc/yum.repos.d/caddy-stable.repo <<'EOF'
[caddy-stable]
name=Caddy
baseurl=https://dl.cloudsmith.io/public/caddy/stable/rpm/el9/$basearch
gpgcheck=1
gpgkey=file:///usr/share/keyrings/caddy-stable-archive-keyring.gpg
EOF
      pkg caddy
    fi
  fi
fi

# --- 5. app code --------------------------------------------------------------
useradd -m -s /bin/bash kec || true
mkdir -p /opt/kec/env /opt/kec/secrets /opt/kec/backups /var/backups/kec-mongo

clone() { # <dir> <repo>
  local dir=$1 repo=$2
  if [ -d "$dir/.git" ]; then
    git -C "$dir" fetch --all
    git -C "$dir" reset --hard origin/main 2>/dev/null || git -C "$dir" reset --hard origin/master
  else
    git clone --depth 1 "$repo" "$dir"
  fi
}
clone /opt/kec/frontend "$FRONTEND_REPO"
clone /opt/kec/backend  "$BACKEND_REPO"

# --- 6. env files --------------------------------------------------------------
# JWT secrets are generated once and persisted, so re-runs of the bootstrap
# keep refresh tokens valid across upgrades.
if [ ! -f /opt/kec/secrets/jwt.env ]; then
  A=$(openssl rand -hex 32); B=$(openssl rand -hex 32)
  printf 'JWT_ACCESS_SECRET=%s\nJWT_REFRESH_SECRET=%s\n' "$A" "$B" > /opt/kec/secrets/jwt.env
  chmod 600 /opt/kec/secrets/jwt.env
fi
if [ -n "$DOMAIN" ]; then
  CORS="https://$DOMAIN"
else
  CORS="http://$(curl -fsSL http://169.254.169.254/latest/meta-data/public-ipv4 2>/dev/null || echo localhost)"
fi

cat > /opt/kec/env/backend.env <<EOF
NODE_ENV=production
PORT=4000
MONGO_URI=mongodb://127.0.0.1:27017/${DEST_DB}?replicaSet=rs0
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

# --- 7. build -----------------------------------------------------------------
echo "building backend..."
cd /opt/kec/backend
npm ci --no-audit --no-fund
npm run build

echo "building frontend (the slow step; swap absorbs the memory)..."
cd /opt/kec/frontend
npm ci --no-audit --no-fund
API_INTERNAL_URL=http://127.0.0.1:4000 NODE_OPTIONS=--max-old-space-size=1536 npx next build

# --- 8. migrate / restore data ---------------------------------------------------
# Two sources, in priority order:
#   EXPORT_URI  pull a live dump from the current database (Atlas) — the
#               migration path; namespaces are remapped SOURCE_DB -> DEST_DB.
#   RESTORE=1   pull a dump previously stored in S3 (already in DEST_DB).
if [ -n "$EXPORT_URI" ]; then
  F=/var/backups/kec-mongo/initial.archive.gz
  echo "pulling mongodump from the source database..."
  mongodump --uri "$EXPORT_URI" --db "$SOURCE_DB" --archive="$F" --gzip
  command -v aws >/dev/null 2>&1 || pkg awscli
  # Whole-database remap via mongorestore's plain '*' glob. The older
  # '\..*' escaped-dot form did not match its glob syntax and silently
  # no-opped, leaving the data in SOURCE_DB instead of DEST_DB.
  mongorestore --archive="$F" --gzip --nsFrom "$SOURCE_DB.*" --nsTo "$DEST_DB.*"
  echo "restored the source database into '$DEST_DB'"
  if [ -n "$BUCKET" ]; then
    # Keep the S3 one-shot archive in DEST_DB namespace so RESTORE=1
    # (which restores without remapping) stays consistent on a clean box.
    F2=/var/backups/kec-mongo/restore-target.archive.gz
    mongodump --db "$DEST_DB" --archive="$F2" --gzip
    aws s3 cp "$F2" "s3://$BUCKET/mongo/restore/kec_erp.archive.gz" \
      || echo "WARNING: S3 copy failed (attach the kec-erp S3 role to the instance). The local dump at $F2 is kept."
  fi
elif [ "$RESTORE" = 1 ]; then
  [ -n "$BUCKET" ] || { echo "RESTORE=1 needs BUCKET set" >&2; exit 1; }
  command -v aws >/dev/null 2>&1 || pkg awscli
  F=/var/backups/kec-mongo/restore.archive.gz
  aws s3 cp "s3://$BUCKET/mongo/restore/kec_erp.archive.gz" "$F"
  mongorestore --archive="$F" --gzip
  echo "restored mongodump from s3://$BUCKET"
fi

# --- 9. systemd units for the two apps ------------------------------------------
cat > /etc/systemd/system/kec-backend.service <<'EOF'
[Unit]
Description=KEC ERP backend (Nest)
After=network-online.target mongod.service
Wants=mongod.service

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

# Without a domain the frontend binds :80 itself, so the non-root user needs
# the CAP_NET_BIND_SERVICE capability; with Caddy it stays on :3000.
if [ -n "$DOMAIN" ]; then NEXT_PORT=3000; NETCAP=""; else NEXT_PORT=80; NETCAP="AmbientCapabilities=CAP_NET_BIND_SERVICE"; fi
cat > /etc/systemd/system/kec-frontend.service <<EOF
[Unit]
Description=KEC ERP frontend (Next)
After=network-online.target kec-backend.service

[Service]
User=kec
WorkingDirectory=/opt/kec/frontend
EnvironmentFile=/opt/kec/env/frontend.env
ExecStart=/opt/kec/frontend/node_modules/.bin/next start -H 0.0.0.0 -p ${NEXT_PORT}
${NETCAP}
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable kec-backend kec-frontend

# --- 10. Caddyfile (only with a domain) -------------------------------------------
if [ -n "$DOMAIN" ]; then
  cat > /etc/caddy/Caddyfile <<EOF
$DOMAIN {
    reverse_proxy 127.0.0.1:3000
}
EOF
  systemctl enable --now caddy
fi

# --- 11. nightly mongo backup (local, optional S3, 30-day retention) --------------
if [ -n "$BUCKET" ]; then
  command -v aws >/dev/null 2>&1 || pkg awscli
fi
cat > /opt/kec/backup.sh <<EOF
#!/usr/bin/env bash
set -euo pipefail
BUCKET="${BUCKET}"
D=\$(date +%F)
OUT=/var/backups/kec-mongo/\$D
mkdir -p "\$OUT"
mongodump --db ${DEST_DB} --archive="\$OUT/kec_erp.archive.gz" --gzip
if [ -n "\${BUCKET}" ]; then
  aws s3 cp "\$OUT/kec_erp.archive.gz" "s3://\${BUCKET}/mongo/\$D/kec_erp.archive.gz" --only-show-errors
fi
find /var/backups/kec-mongo -maxdepth 1 -mindepth 1 -type d -mtime +30 -exec rm -rf {} +
echo "\$(date -Iseconds) backup done"
EOF
chmod +x /opt/kec/backup.sh
{ crontab -l 2>/dev/null | grep -v '/opt/kec/backup.sh' || true; \
  echo '10 2 * * * /opt/kec/backup.sh >> /var/log/kec-backup.log 2>&1'; } | crontab -

# --- 12. firewall -------------------------------------------------------------------
if [ "$DISTRO" = apt ]; then
  ufw allow OpenSSH
  ufw allow 80/tcp
  ufw allow 443/tcp
  ufw --force enable
else
  echo "Amazon Linux: the EC2 security group is the firewall; nothing to enable locally."
fi

# --- 13. start the apps ---------------------------------------------------------------
systemctl start kec-backend kec-frontend
sleep 3

echo
echo "============================================================"
echo " KEC ERP deployed on $CORS"
echo   "MongoDB : loopback only, replica set rs0, state $(mongosh --quiet --eval 'rs.status().myState' 2>/dev/null || echo '?')"
echo   "Backend : http://127.0.0.1:4000 (systemd: kec-backend)"
echo   "Frontend: port ${NEXT_PORT}${NETCAP:+ (non-root :80 via CAP_NET_BIND_SERVICE)} (systemd: kec-frontend)"
[ -n "$BUCKET" ] && echo   "S3      : s3://$BUCKET/mongo/"
echo   "Backup  : nightly 02:10 -> /var/backups/kec-mongo${BUCKET:+ (+ S3)}"
echo
echo " NEXT STEPS"
echo   "1. Verify:  systemctl status kec-backend kec-frontend"
echo   "           curl -sI http://127.0.0.1:${NEXT_PORT}/"
[ -z "$DOMAIN" ] && echo   "2. Browser:  $CORS  (port 80 must be open in the security group)"
[ -n "$DOMAIN" ] && echo   "2. Point the DNS A record at this instance, then 'systemctl reload caddy'."
echo   "3. EC2 console: add an EBS automatic-snapshot schedule (7 days)"
echo   "   as the second backup layer alongside the nightly dumps."
echo "============================================================"
