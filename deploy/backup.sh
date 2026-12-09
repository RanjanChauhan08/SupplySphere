#!/bin/sh
# Nightly ENCRYPTED logical backup (cron: 15 2 * * * /opt/supplysphere/deploy/backup.sh). Keeps 14 days. Copy the folder off the VM too.
# Set BACKUP_PASSPHRASE in the environment (never in git).
set -eu
: "${BACKUP_PASSPHRASE:?set BACKUP_PASSPHRASE}"
DIR="${BACKUP_DIR:-/var/backups/supplysphere}"; mkdir -p "$DIR"; umask 077
docker compose exec -T db pg_dump -U supplysphere -Fc supplysphere | openssl enc -aes-256-cbc -pbkdf2 -salt -pass env:BACKUP_PASSPHRASE > "$DIR/supplysphere-$(date +%F).dump.enc"
find "$DIR" -name '*.enc' -mtime +14 -delete
echo "backup ok: $(ls -1 "$DIR" | tail -2 | tr '\n' ' ')"
