#!/bin/bash
# Журнал прокси сайта: без параметров адреса и личных ссылок, 14 дней (27.12.2026).
#
# Traefik 3.6 пишет адрес запроса целиком, вместе с кодом карты и номером заказа, и сам старое не
# удаляет. Раз в 10 минут забираем накопленное, вырезаем лишнее и складываем по дням.
# Сам файл не подменяем, только опустошаем: Traefik дописывает в конец, а CrowdSec следит за этим же
# файлом — новый файл он не увидел бы до своего перезапуска.
# Ставится на хост сайта: /usr/local/sbin/rb-proxy-log + /etc/cron.d/rb-proxy-log
#   */10 * * * * root /usr/local/sbin/rb-proxy-log
set -euo pipefail
umask 077
raw=${RB_PROXY_RAW:-/data/coolify/proxy/access.log}
keep=${RB_PROXY_KEEP:-/var/log/rb-proxy}
days=14
part="$raw.part"

# Всё после «?» и личная часть пути (подарок, оплата, код карты, заказ).
clean() { sed -E 's/\?[^ "]*//g; s#/(gift|pay|wb)/[^ "/]+#/\1/[…]#g; s#/(admin|api)/orders/[^ "/]{10,}#/\1/orders/[…]#g'; }

exec 9>"/run/lock/rb-proxy-log.lock"
flock -n 9 || exit 0
mkdir -p "$keep"

# Хвост прошлого раза, если его прервали: сначала он.
flush() {
  [[ -s "$part" ]] && clean < "$part" >> "$keep/access-$(date -u +%F).log"
  rm -f "$part"
}
flush
if [[ -s "$raw" ]]; then
  cp "$raw" "$part"
  : > "$raw"
  flush
fi
find "$keep" -name 'access-*.log' -mtime +"$((days - 1))" -delete
