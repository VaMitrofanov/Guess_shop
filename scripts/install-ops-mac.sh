#!/bin/bash
set -euo pipefail
umask 077
cd "$(dirname "$0")"
dir="$HOME/Library/Application Support/RobloxBankOps"
mkdir -p "$dir" "$HOME/Library/LaunchAgents"
if [[ ! -x "$dir/vault-tool" ]]; then swiftc -O ops-vault.swift -o "$dir/vault-tool"; fi
install -m 700 ops-backup.sh "$dir/ops-backup.sh"
"$dir/ops-backup.sh" --init
job="$HOME/Library/LaunchAgents/ru.robloxbank.backup.plist"
cat >"$job" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>Label</key><string>ru.robloxbank.backup</string>
<key>ProgramArguments</key><array><string>$dir/ops-backup.sh</string></array>
<key>StartInterval</key><integer>14400</integer><key>RunAtLoad</key><true/>
<key>StandardErrorPath</key><string>$dir/backup.log</string>
</dict></plist>
PLIST
plutil -lint "$job"
launchctl bootstrap "gui/$(id -u)" "$job"
