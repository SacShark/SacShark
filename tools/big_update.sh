#!/bin/bash
# 大版本更新（macOS）：由 big.js 启动，参数都在 SAC_* 环境变量里。
# 先把 dmg 里的新程序复制到旧程序旁边并核对 → 写 started（程序看到后退出）→ 换上 → 打开 → 等新版写 booted.json；不行就换回旧的。
set -u
say() { echo "$(date '+%m-%d %H:%M:%S') $*" >> "$SAC_LOG"; }
PARENT="$(dirname "$SAC_DIR")"; NEW="$PARENT/.sacshark-new.app"; OLD="$PARENT/.sacshark-old.app"; MNT="$SAC_WORK/mnt"
result() { # ok error restored
  local e; e="$(printf '%s' "$2" | tr -d '\000-\037"\\')"
  printf '{"ok":%s,"error":"%s","restored":%s,"from":"%s","to":"%s"}' "$1" "$e" "$3" "$SAC_FROM" "$SAC_TO" > "$SAC_RESULT.tmp" && mv -f "$SAC_RESULT.tmp" "$SAC_RESULT"
}
launch() { if [ -n "${AGENT_DESK_DATA_DIR:-}" ]; then open -n --env "AGENT_DESK_DATA_DIR=$AGENT_DESK_DATA_DIR" "$SAC_DIR"; else open -n "$SAC_DIR"; fi; }
early() { say "没开始换：$1"; hdiutil detach "$MNT" -force >/dev/null 2>&1; rm -rf "$NEW"; result false "$1" true; exit 1; }

say "== $SAC_FROM -> $SAC_TO  $SAC_DIR"
rm -rf "$NEW"; mkdir -p "$MNT"
hdiutil attach "$SAC_INSTALLER" -nobrowse -readonly -noautoopen -mountpoint "$MNT" >> "$SAC_LOG" 2>&1 || early "can't open the dmg"
SRC="$(ls -d "$MNT"/*.app 2>/dev/null | head -1)"; [ -n "$SRC" ] || early "no app in the dmg"
ditto "$SRC" "$NEW" >> "$SAC_LOG" 2>&1 || early "can't copy the new app"
hdiutil detach "$MNT" -force >/dev/null 2>&1
V="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$NEW/Contents/Info.plist" 2>/dev/null)"
[ "$V" = "$SAC_TO" ] || early "version in the dmg is $V"
codesign --verify --deep "$NEW" >> "$SAC_LOG" 2>&1 || early "the new app failed its signature check"
[ -e "$OLD" ] && rm -rf "$OLD"
echo ok > "$SAC_STARTED"

for _ in $(seq 1 50); do kill -0 "$SAC_PID" 2>/dev/null || break; sleep 0.5; done
kill -9 "$SAC_PID" 2>/dev/null; pkill -9 -f "$SAC_DIR/Contents/" 2>/dev/null; sleep 0.5
osascript -e 'on run a' -e 'display notification (item 1 of a) with title (item 2 of a)' -e 'end run' "$SAC_TEXT" "$SAC_TITLE" >/dev/null 2>&1
if ! mv "$SAC_DIR" "$OLD" 2>>"$SAC_LOG"; then rm -rf "$NEW"; result false "can't replace the app in $PARENT" true; launch; exit 1; fi
if ! mv "$NEW" "$SAC_DIR" 2>>"$SAC_LOG"; then mv "$OLD" "$SAC_DIR"; result false "can't put the new app in place" true; launch; exit 1; fi
say "已换上，启动新版"; launch >> "$SAC_LOG" 2>&1
for _ in $(seq 1 300); do
  if grep -q "\"v\":\"$SAC_TO\"" "$SAC_BOOTED" 2>/dev/null; then
    say "新版起来了"; result true "" true; rm -rf "$OLD"; rm -f "$SAC_INSTALLER" "$SAC_STARTED"; rmdir "$MNT" 2>/dev/null; exit 0
  fi
  sleep 0.5
done
say "新版 150 秒没起来，还原旧版"
pkill -9 -f "$SAC_DIR/Contents/" 2>/dev/null; sleep 1
rm -rf "$SAC_DIR"; R=true; mv "$OLD" "$SAC_DIR" 2>>"$SAC_LOG" || R=false
result false "the new version didn't start" $R; launch; exit 1
