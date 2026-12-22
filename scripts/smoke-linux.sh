#!/usr/bin/env bash
# Does the packaged Linux app start and stay up? Needs xvfb-run and a build in
# dist/. Its home is a temporary one, so nothing of yours is touched.
set -euo pipefail
cd "$(dirname "$0")/.."

dir=$(ls -d dist/linux*-unpacked | head -1)
for module in better-sqlite3 node-pty; do
  [ -n "$(find "$dir/resources/app.asar.unpacked/node_modules/$module" -name '*.node')" ] \
    || { echo "No .node binary unpacked for $module"; exit 1; }
done

HOME=$(mktemp -d); export HOME
export XDG_CONFIG_HOME="$HOME/.config"
code=0
# No sandbox: it wants a setuid helper, which only an installed package has.
timeout 25 xvfb-run -a "$dir/wootonpad" --no-sandbox --disable-gpu >"$HOME/out.log" 2>&1 || code=$?
cat "$HOME/out.log"
find "$XDG_CONFIG_HOME" -name main.log -exec cat {} +
# 124: still running when the time was up.
[ "$code" = 124 ] || { echo "The app exited by itself with code $code"; exit 1; }
[ -f "$HOME/.wootonpad/wootonpad.db" ] || { echo "The database was not created"; exit 1; }
if grep -rqE 'ERR_DLOPEN_FAILED|Cannot find module|Uncaught Exception' "$HOME/out.log" "$XDG_CONFIG_HOME"; then
  echo "A module did not load"; exit 1
fi
echo "Started and stayed up"
