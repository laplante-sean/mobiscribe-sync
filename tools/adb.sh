#!/usr/bin/env bash
# Locate the Windows adb.exe from WSL (or a native adb) and exec it.
# Override with ADB=/path/to/adb.exe.
set -euo pipefail
find_adb() {
  if [[ -n "${ADB:-}" ]]; then echo "$ADB"; return; fi
  command -v adb.exe 2>/dev/null && return
  local c
  for c in /mnt/c/Users/*/AppData/Local/Microsoft/WinGet/Packages/Google.PlatformTools_*/platform-tools/adb.exe \
           /mnt/c/Users/*/AppData/Local/Android/Sdk/platform-tools/adb.exe \
           /mnt/c/platform-tools/adb.exe; do
    [[ -x "$c" ]] && { echo "$c"; return; }
  done
  command -v adb 2>/dev/null && return
  echo "adb not found; set ADB=" >&2; exit 1
}
# adb.exe can't start in a UNC (\\wsl.localhost) cwd cleanly; run from /tmp.
cd /tmp
exec "$(find_adb)" "$@"
