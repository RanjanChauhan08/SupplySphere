#!/bin/sh
# Restore DRILL: decrypts a backup into a SCRATCH database (never the live one) and compares row counts, proving the backup is usable.
# Usage: BACKUP_PASSPHRASE=... deploy/restore.sh /var/backups/supplysphere/supplysphere-2030-01-01.dump.enc
set -eu
: "${BACKUP_PASSPHRASE:?set BACKUP_PASSPHRASE}"
DUMP="$1"
docker compose exec -T db psql -U supplysphere -d postgres -c 'DROP DATABASE IF EXISTS supplysphere_restore_check' -c 'CREATE DATABASE supplysphere_restore_check'
openssl enc -d -aes-256-cbc -pbkdf2 -pass env:BACKUP_PASSPHRASE < "$DUMP" | docker compose exec -T db pg_restore -U supplysphere -d supplysphere_restore_check --no-owner
for t in suppliers items purchase_orders po_lines goods_receipts batches stock_ledger stock_balances boms work_orders material_reservations inspections dispatches audit_events; do
  live=$(docker compose exec -T db psql -U supplysphere -d supplysphere -tAc "select count(*) from $t")
  copy=$(docker compose exec -T db psql -U supplysphere -d supplysphere_restore_check -tAc "select count(*) from $t")
  echo "$t live=$live restored=$copy"
done
echo "Drill finished. Record the date, who ran it and the result in docs/DEPLOYMENT.md (restore log)."
