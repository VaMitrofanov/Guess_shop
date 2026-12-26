#!/bin/bash
# Только отдельный временный PostgreSQL без сети и постоянных томов.
set -euo pipefail
umask 077
exec 9>/run/lock/rb-restore-drill
flock -n 9 || exit 0
dump=$(find /root/pg-backups -name 'robloxbank-*.dump' -mmin -120 -printf '%T@ %p\n' |sort -rn |awk 'NR==1 {print $2}')
test -s "$dump"
id=$(docker run -d --rm --network none --cpus=.5 --memory=512m --tmpfs /var/lib/postgresql/data:rw,size=350m -e POSTGRES_HOST_AUTH_METHOD=trust postgres:17)
trap 'docker stop -t 3 "$id" >/dev/null || true' EXIT
for i in {1..60}; do docker exec "$id" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1 && break; sleep 1; done
docker exec -i "$id" pg_restore -U postgres --exit-on-error --no-owner --no-acl -d postgres < "$dump"
docker exec "$id" psql -U postgres -Atc 'select (exists(select from "WbOrder") and exists(select from "User") and exists(select from "OrderEvent") and not exists(select from "WbOrderGamepass" p left join "WbOrder" o on p."orderId"=o.id where o.id is null))' |grep -qx t
date -u +%s >/var/lib/rb-restore-ok
echo "restore verified"
