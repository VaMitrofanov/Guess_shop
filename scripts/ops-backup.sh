#!/bin/bash
set -euo pipefail
umask 077
cd "$HOME/Library/Application Support/RobloxBankOps"
mkdir -p vault
export PATH="/opt/homebrew/opt/libpq/bin:/opt/homebrew/bin:/usr/bin:/bin"
name="vault/$(date -u +%Y%m%d).dump.gcm"
report() {
  local stamp remote
  stamp=$(stat -f %m "$name")
  ssh -o BatchMode=yes -o ConnectTimeout=12 ams "/usr/local/sbin/rb-ops-signal mac $stamp"
  remote=$(ssh -o BatchMode=yes -o ConnectTimeout=12 rf 'find /root/ams-backups -name "*.dump" -size +1M -printf "%T@\n" | sort -nr | head -1')
  [[ "$remote" =~ ^[0-9]{10}\. ]] && ssh -o BatchMode=yes -o ConnectTimeout=12 ams "/usr/local/sbin/rb-ops-signal rf ${remote%.*}"
}
if [[ -s "$name" ]]; then ./vault-tool open < "$name" | { pg_restore --list && cat >/dev/null; } >/dev/null; report; exit; fi
args=()
if [[ "${1:-}" == --init ]] && ! compgen -G 'vault/*.gcm' >/dev/null; then args=(--init); fi
tmp=$(mktemp vault/.incoming.XXXXXX)
trap 'unlink "$tmp" 2>/dev/null || true' EXIT
ssh -o BatchMode=yes -o ConnectTimeout=12 -o ServerAliveInterval=15 -o ServerAliveCountMax=3 ams 'test -n "$(find /root/pg-backups -name "robloxbank-*.dump" -mmin -120 -print -quit)" && /usr/local/sbin/pg-backup-latest.sh' | ./vault-tool seal ${args[@]+"${args[@]}"} > "$tmp"
./vault-tool open < "$tmp" | { pg_restore --list && cat >/dev/null; } | grep 'TABLE DATA public WbOrder ' >/dev/null
mv "$tmp" "$name"
date -u > last-backup
report
# Храним 30 последних успешных копий, даже при длительном отключении.
ls -1t vault/*.dump.gcm | tail -n +31 | while IFS= read -r old; do unlink "$old"; done
