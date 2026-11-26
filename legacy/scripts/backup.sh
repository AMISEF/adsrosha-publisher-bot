#!/usr/bin/env bash
# Daily database backup. Add to crontab:  0 4 * * * /root/adagency/scripts/backup.sh
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; source .env; set +a
mkdir -p backups
file="backups/db-$(date +%F-%H%M).sql.gz"
docker compose exec -T postgres pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB" | gzip > "$file"
# Keep the last 14 backups
ls -1t backups/db-*.sql.gz | tail -n +15 | xargs -r rm --
echo "backup saved: $file"
