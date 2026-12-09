# Deployment and operations (A09, A14)

**Local / any VM:** `docker compose up -d --build` (or `start.cmd`). **Production-style:** `docker compose -f docker-compose.yml -f deploy/docker-compose.prod.yml up -d` on a cloud VM.

| Concern | How |
|---|---|
| HTTPS + proxy | Caddy (`deploy/Caddyfile`) with automatic certificates. Point DNS `supplysphere.<domain>` (web) and `api.supplysphere.<domain>` (API) at the VM. |
| Secrets | `.env` on the VM (not in git) or Docker secrets via `*_FILE`. Required: `JWT_ACCESS_SECRET`, `SERVICE_TOKEN_SECRET` (32+ chars). The API refuses to start with a missing or weak one. |
| Configuration | `PO_APPROVAL_LIMIT`, `ADJUSTMENT_AUTO_LIMIT`, `RECEIPT_TOLERANCE`, `MRP_URL`, `OPS_URL`, `PROVIDERS_URL`, `JOB_BACKEND` (`bullmq` or `inline` for single instance). |
| Monitoring | `/health` (liveness), `/ready` (database + Redis), `/metrics` (Prometheus): request latency, `supplysphere_stock_movements_total`, `supplysphere_reservations_total{outcome}`, `supplysphere_goods_receipts_total{outcome}`, provider call outcomes, notification lag. Alert on: ready failing, shipments pending > 15 min, reconcile mismatches > 0, failed jobs > 0. |
| Backups | `deploy/backup.sh` nightly (encrypted `pg_dump`, 14-day retention); `deploy/restore.sh <dump>` restores into a scratch database and compares row counts for the key tables. Rehearse monthly. |
| Resource limits | `mrp` 2 CPU / 1G (a large planning run cannot starve the API), `api` 512M, `worker` 1 CPU / 512M, `db` 512M, `redis` 128M. |
| Graceful shutdown | API and worker stop accepting work, finish in-flight requests and jobs, then close pools. |
| Migrations | Numbered SQL files applied by the `migrate` service before the API starts; applied files are checksummed and never edited. |
| Scheduled jobs | `low-stock-scan`, `release-orphan-reservations`, `retry-shipments` run from the worker; finance can run any of them from `POST /jobs/{name}/run`. |

**Restore log** (fill in after each drill): date · who · dump file · result.

Not done from the authoring environment: a live cloud deployment (no cloud account or DNS) and Docker image builds (no Docker daemon). CI builds the images and runs `scripts/smoke.py` against the composed stack.
