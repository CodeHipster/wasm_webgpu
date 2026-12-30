#!/bin/bash
# Finds the max number of particles for performance.md: runs ?scenario=maximum in headless Chrome (macOS).
# Optional argument: the stiffness in percent, for example ./perf-test.sh 60. Without it, the engine's default.
# Pauses when the computer is throttled because of heat. Close other programs that use the GPU.
cd "$(dirname "$0")" || exit 1
PORT=8099
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
LEVEL=thermal-level.tmp
TMP=$(mktemp -d)

level() { notifyutil -g com.apple.system.thermalpressurelevel | awk '{print $2}' > "$TMP/level" && mv "$TMP/level" "$LEVEL"; }
cleanup() { kill $CHROME_PID $SERVER_PID 2>/dev/null; wait 2>/dev/null; rm -rf "$TMP" "$LEVEL"; }
trap cleanup EXIT
trap 'exit 1' INT TERM

level
miniserve . --index index.html -p $PORT --header "Cache-Control: no-store" >/dev/null 2>&1 &
SERVER_PID=$!
sleep 1
"$CHROME" --headless=new --user-data-dir="$TMP/profile" --no-first-run --window-size=1400,1100 \
  --enable-logging=stderr "http://localhost:$PORT/?scenario=maximum${1:+&stiffness=$1}" > "$TMP/log" 2>&1 &
CHROME_PID=$!

shown=0
while kill -0 $CHROME_PID 2>/dev/null; do
  level
  grep -E 'maximum: |Uncaught' "$TMP/log" | sed -E 's/.*CONSOLE[^"]*"//; s/", source: .*//' > "$TMP/lines"
  tail -n +$((shown + 1)) "$TMP/lines"
  shown=$(wc -l < "$TMP/lines")
  grep -qE 'maximum: done|Uncaught' "$TMP/lines" && break
  sleep 2
done
