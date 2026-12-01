#!/usr/bin/env bash
# Run the packaged Windows app (dist/win-unpacked) from WSL with the MSYNC_* test hooks.
# Paths in MSYNC_* vars are translated to Windows paths via WSLENV (/p). Use dirs under /mnt/c for userData
# (SQLite on the \\wsl$ share is slow and has locking quirks).
#   MSYNC_USER_DATA=/mnt/c/.../ud MSYNC_SCREENSHOT=/mnt/c/.../x.png scripts/run-win.sh [electron args]
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
# Run from a copy on C: (executing from the \\wsl$ share is slow and lacks the exec bit).
win_tmp="$(wslpath "$(cmd.exe /c 'echo %LOCALAPPDATA%' 2>/dev/null | tr -d '\r')")/Temp/msync-app"
mkdir -p "$win_tmp"
if command -v rsync >/dev/null; then rsync -a --delete "$here/dist/win-unpacked/" "$win_tmp/"; else rm -rf "$win_tmp" && cp -r "$here/dist/win-unpacked" "$win_tmp"; fi
exe="$win_tmp/MobiScribeSync.exe"
wslenv=""
for v in MSYNC_USER_DATA MSYNC_SCREENSHOT MSYNC_NET_AUDIT MSYNC_EXPORT_DIR MSYNC_IMPORT_DIR; do [[ -n "${!v:-}" ]] && wslenv+="$v/p:"; done
for v in MSYNC_AUDIT_MS MSYNC_AUTOSYNC MSYNC_AUDIT_OCR MSYNC_AUDIT_USB MSYNC_AUDIT_BLUETOOTH MSYNC_SCREENSHOT_JS MSYNC_WINDOW_SIZE; do [[ -n "${!v:-}" ]] && wslenv+="$v:"; done
cd /mnt/c   # Windows process needs a Windows-native cwd
WSLENV="${wslenv}${WSLENV:-}" exec "$exe" "$@"
