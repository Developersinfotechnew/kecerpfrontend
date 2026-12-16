# KEC ERP — single-instance AWS deployment

One EC2 instance runs the whole stack, same-origin, zero code changes:

```
Internet ──► Caddy (HTTPS, :443)
              └─► Next.js (:3000)   ← rewrites() proxies /api →
                   NestJS backend (:4000)
                        ├─ MongoDB rs0 (:27017, loopback only)
                        └─ Redis     (:6379,  loopback only)
```

The browser sees a single origin, so the `httpOnly` refresh cookie
(`sameSite=lax`) behaves exactly as it does behind Vercel's `/api` proxy.

## Cost (us-east-1, new account)

| Item | Spec | ~$/mo |
|---|---|---|
| EC2 | t2.micro / t3a.micro (1 vCPU / 1 GB) | ~$12 (free for 12 mo on accounts created before mid-2025, else ~$1–20 credits) |
| EBS gp3 | 30 GB | ~$2.50 |
| EBS snapshots | 7-day retention, ~10 GB used | ~$1 |
| S3 | versioned bucket, nightly dumps | ~$1 |
| **Total** | | **~$17–20** |

## 1. AWS console (one time, ~10 min)

1. **S3 bucket** `kec-erp-backups` — versioning **on**, MFA delete optional.
   Create a `mongo/` and `mongo/restore/` prefix (folders are implicit).
2. **IAM role** `kec-erp-instance` (trusted entity: EC2) with an inline
   policy from `iam-policy.json` attached.
3. **Security group** `kec-erp-sg`:
   - ingress 22/tcp — **your office/home IP only** (or an SSM-only box: no
     port 22, use Session Manager — the bootstrap still works over SSM).
   - ingress 80,443/tcp — 0.0.0.0/0.
   - egress — all.
   - No 27017 or 6379 ingress: they are loopback-only, so they can't be
     port-scanned through the SG either.
4. **EC2 instance**: Ubuntu 24.04 LTS, `t2.micro` (or `t3a.micro`), 30 GB
   gp3, IAM role `kec-erp-instance`, security group above. No EIP needed
   if the domain is on Route 53/your DNS provider — just point an A record
   at the public IP.

## 2. Run the bootstrap on the new instance

On the instance (via Session Manager or SSH, as root/sudo). This pulls the
live Atlas database straight into the new box and stores a copy in S3:

```bash
BUCKET=kec-erp-backups \
BACKEND_REPO=https://github.com/Developersinfotechnew/Kecerpbackend \
FRONTEND_REPO=https://github.com/Developersinfotechnew/kecerpfrontend \
EXPORT_URI='mongodb+srv://<user>:<pass>@kecerp.yb5mwtc.mongodb.net/kec_erp_dev' \
./bootstrap.sh            # this repo's deploy/bootstrap.sh
```

No DOMAIN yet → the script serves on `http://<instance IP>`; Caddy will
switch to HTTPS the moment you add one:
`DOMAIN=erp.yourdomain.com BUCKET=… ./bootstrap.sh` again (idempotent),
point the DNS A record at the IP, `systemctl reload caddy`.

What it does, in order: 2 GB swap → Node 22 → MongoDB 8.0 as a
single-node replica set `rs0` bound to 127.0.0.1 → Redis → Caddy →
clone both repos → generate and persist JWT secrets → build backend and
frontend → **pull + restore the source database** (EXPORT_URI) → systemd
units → Caddyfile → nightly 02:10 `mongodump` → S3 + local 30-day
retention → ufw → start both apps.

`RESTORE=1` (instead of EXPORT_URI) re-creates the box from the S3 dump
for the future.

> **Security:** the `EXPORT_URI` password lives only in the run command
> and the console session — it is not written to the repo or the instance's
> env files. Rotate that Atlas user's password after cutover.

## 4. Cutover

1. On the new box: `systemctl status kec-backend kec-frontend`, then
   `curl -sI https://erp.yourdomain.com/`.
2. Log in, and run the whole flow once: RFQ → invite suppliers → rates →
   technical marks → clear → commercial comparison → award.
3. **Stop writes** on the old deployment (Vercel/Render), export one
   **final** `mongodump`, upload to `mongo/restore/`, run
   `mongorestore --archive=… --gzip` on the new box (`systemctl stop
   kec-backend` first, restore, start). This closes the gap between your
   test flow and the last user's writes.
4. Point the domain at the new instance (or it's already there via the
   DOMAIN var). Watch for 24 h: `journalctl -u kec-backend -f`,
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

# restore a specific day
systemctl stop kec-backend
gunzip -c /var/backups/kec-mongo/2026-07-09/kec_erp.archive.gz \
  | mongorestore --archive --gzip
systemctl start kec-backend

# watch the nightly backup
tail -f /var/log/kec-backup.log
```

## Security posture to keep

- Mongo and Redis bind to `127.0.0.1` — not reachable from the internet at
  all. `MONGO_URI` in `backend.env` has no credentials for the same reason;
  **do not** add public 27017 to the SG, ever.
- `backend.env` and `jwt.env` are `chmod 600`; re-running bootstrap reuses
  the generated JWT secrets, so refresh tokens stay valid across upgrades.
- `SEED_DEMO_USERS=0` in production — the demo accounts must not exist on
  a live system.
- EBS snapshot schedule (7-day) in the EC2 console is your **second**,
  independent of S3, backup layer: it covers the app + data volume
  atomically; the S3 dumps are your portable record-level restore.
