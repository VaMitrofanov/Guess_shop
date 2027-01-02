#!/bin/bash
set -euo pipefail
# Только имена служебных проверок и целые секунды UTC.
record() {
  [[ "$1" =~ ^(restore|backup|mac|rf)$ && "$2" =~ ^[0-9]{10}$ ]] || exit 2
  local pg
  pg=$(docker ps --filter ancestor=postgres:17 -q)
  [[ "$pg" =~ ^[0-9a-f]+$ ]] || exit 3
  docker exec -i "$pg" sh -c 'psql -v ON_ERROR_STOP=1 -q -U "$POSTGRES_USER" -d "$POSTGRES_DB"' <<SQL
INSERT INTO "ServiceHeartbeat" ("serviceKey","lastSeenAt","status","createdAt","updatedAt")
VALUES ('ops-$1', to_timestamp($2) AT TIME ZONE 'UTC','HEALTHY',now(),now())
ON CONFLICT ("serviceKey") DO UPDATE SET "lastSeenAt"=EXCLUDED."lastSeenAt","updatedAt"=now();
SQL
}
case ${1:-local} in
  local)
    latest=$(find /root/pg-backups -name 'robloxbank-*.dump' -size +1M -printf '%T@\n' |sort -nr |head -1)
    record backup "${latest%.*}"
    record restore "$(cat /var/lib/rb-restore-ok)" ;;
  mac|rf) record "$1" "$2" ;;
  *) exit 2 ;;
esac
