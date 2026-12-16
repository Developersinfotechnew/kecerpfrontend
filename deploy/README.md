# KEC ERP — single-instance AWS deployment

One EC2 instance runs the whole stack, same-origin, zero code changes:

```
Internet ──► Caddy (HTTPS, :443)            [only when DOMAIN is set]
              └─► Next.js (:3000, or :80)   ← rewrites() proxies /api →
                   NestJS backend (:4000)
                        ├─ MongoDB rs0 (:27017, loopback only)
                        └─ Redis     (:6379,  loopback only)
```

The browser sees a single origin, so the `httpOnly` refresh cookie
(`sameSite=lax`) behaves exactly as it does behind Vercel's `/api` proxy.

Works on **Amazon Linux 2023** and **Ubuntu 22.04/24.04/26.04**. The
bootstrap auto-detects `dnf` vs `apt`; on Ubuntu it pins the apt codename
to an LTS (26.04 "resolute" → `noble`) because the MongoDB 8 and Node 22
repos only publish for LTS releases.

## Cost (ap-south-1, new account — free tier applies)

| Item | Spec | ~$/mo |
|---|---|---|
| EC2 | t3.micro / t2.micro (2 vCPU burst / 1 GB) | ~$10–14 (free-tier eligible for 12 mo on accounts created before 2025-07) |
| EBS gp3 | 30 GB | ~$2.50 |
| EBS snapshots | 7-day retention, ~10 GB used | ~$1 |
| S3 | bucket, nightly dumps | ~$1 |
| **Total** | | **~$15–20** |

## 1. AWS console (one time, ~10 min)

1. **S3 bucket** `kec-erp-backups` — public access **blocked**; versioning
   optional (recommended). `mongo/` and `mongo/restore/` prefixes are
   implicit — nothing to create.
2. **IAM role** `kec-erp-instance` (trusted entity: EC2) with the policy
   in `iam-policy.json` attached. **Attach it to the instance** —
   EC2 → instance → Actions → Security → Change IAM role. Without it the
   nightly S3 copy prints a warning and keeps the local dump only (it is
   non-fatal by design, so the bootstrap still succeeds on a role-less box).
3. **Security group** `kec-erp-sg`:
   - ingress 22/tcp — **your office/home IP only** (or no 22: use SSM
     Session Manager, which the bootstrap also works over).
   - ingress 80,443/tcp — 0.0.0.0/0.
   - egress — all.
   - No 27017 or 6379 ingress: both bind to `127.0.0.1`, so they can't be
     reached through the SG either.
4. **Atlas IP allowlist**: add the instance's public IP to the cluster's
   *Network Access → IP Access List*, or the migration `mongodump` is
   rejected.
5. **EC2 instance**: Amazon Linux 2023 (or Ubuntu 24.04), `t3.micro`
   (or `t2.micro`), 30 GB gp3, IAM role `kec-erp-instance`, the SG above.
   No EIP needed — point a DNS A record at the public IP once you have a
   domain.

## 2. Run the bootstrap on the new instance

Via Session Manager or SSH, as root/sudo. This pulls the live Atlas
database straight into the new box and stores a copy in S3:

```bash
cd /opt && git clone --depth 1 https://github.com/Developersinfotechnew/kecerpfrontend.git kec-deploy
cd kec-deploy/deploy
BUCKET=kec-erp-backups \
BACKEND_REPO=https://github.com/Developersinfotechnew/Kecerpbackend.git \
FRONTEND_REPO=https://github.com/Developersinfotechnew/kecerpfrontend.git \
EXPORT_URI='mongodb+srv://<user>:<pass>@kecerp.yb5mwtc.mongodb.net/kec_erp_dev' \
./bootstrap.sh 2>&1 | tee /var/log/kec-bootstrap.log
```

No `DOMAIN` yet → the script serves on `http://<instance IP>` (Next
binds :80 directly, via `CAP_NET_BIND_SERVICE`). Add a domain later:
`DOMAIN=erp.yourdomain.com BUCKET=… ./bootstrap.sh` again (idempotent),
point the A record at the IP, `systemctl reload caddy`.

What it does, in order: 2 GB swap → Node 22 → MongoDB 8.0 as a
single-node replica set `rs0` bound to 127.0.0.1 → Redis → Caddy (only
with `DOMAIN`) → clone both repos → generate + persist JWT secrets →
build backend (`npm ci && npm run build`) and frontend (`next build`,
`NODE_OPTIONS=--max-old-space-size=1536` so the 1 GB box survives) →
**pull the source database via `mongodump` and remap namespaces
`kec_erp_dev.* → kec_erp.*` (override with `SOURCE_DB`/`DEST_DB`)** →
copy the dump to `s3://$BUCKET/mongo/restore/` (non-fatal if the role
is missing) → systemd units `kec-backend`/`kec-frontend` → Caddyfile →
nightly 02:10 `mongodump` → S3 + local 30-day retention → firewall
(ufw on apt; AL2023 uses the SG as the firewall) → start both apps.

`RESTORE=1` (instead of `EXPORT_URI`) re-creates the box from the S3
dump for the future.

> **Security:** the `EXPORT_URI` password lives only in the run command
> and the console session — it is never written to the repo or to the
> instance's env files. **Rotate that Atlas user's password after
> cutover** (a value pasted in chat counts as exposed).

## 3. Cutover

1. On the new box: `systemctl status kec-backend kec-frontend`, then
   `curl -sI http://127.0.0.1/` (or `https://erp.yourdomain.com/` once
   Caddy is in front).
2. Log in, and run the whole flow once: RFQ → invite suppliers → rates →
   technical marks → clear → commercial comparison → award.
3. **Stop writes** on the old deployment (Vercel/Render), export one
   **final** `mongodump`, upload to `s3://kec-erp-backups/mongo/restore/`,
   on the new box: `systemctl stop kec-backend`, `mongorestore
   --archive=… --gzip`, `systemctl start kec-backend`. This closes the
   gap between your test flow and the last user's writes.
4. Point the domain at the new instance (or it's already there via the
   `DOMAIN` var). Watch for 24 h: `journalctl -u kec-backend -f`,
   `/var/log/kec-backup.log`.
5. Cancel Vercel/Render. Keep the S3 dumps — they are your backup.

## Operations cheat sheet

```bash
# update the app
systemctl stop kec-backend kec-frontend
git -C /opt/kec/backend pull && cd /opt/kec/backend && npm ci && npm run build
git -C /opt/kec/frontend pull && cd /opt/kec/frontend && npm ci \
  && API_INTERNAL_URL=http://127.0.0.1:4000 npx next build
systemctl start kec-backend kec-frontend

# restore a specific day (the dump is already gzip; do NOT gunzip it
# again, pass the .gz straight to --archive)
systemctl stop kec-backend
mongorestore --archive=/var/backups/kec-mongo/2026-07-09/kec_erp.archive.gz --gzip
systemctl start kec-backend

# watch the nightly backup
tail -f /var/log/kec-backup.log
```

## Security posture to keep

- Mongo and Redis bind to `127.0.0.1` — not reachable from the internet
  at all. `MONGO_URI` in `backend.env` therefore carries no
  credentials; **do not** add public 27017 to the SG, ever.
- `backend.env` and `jwt.env` are `chmod 600`; re-running bootstrap
  reuses the generated JWT secrets, so refresh tokens stay valid across
  upgrades.
- `SEED_DEMO_USERS=0` in production — the demo accounts must not exist
  on a live system.
- EBS snapshot schedule (7-day) in the EC2 console is your **second**,
  independent of S3, backup layer: it covers the app + data volume
  atomically; the S3 dumps are the portable record-level restore.
