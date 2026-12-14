#!/usr/bin/env bash
# Starts the AVD headless and waits until Android has booted. One cold retry on a boot timeout.
# Usage: boot-emulator.sh <avd name> <log file>
# GPU mode: EMU_GPU (default swangle_indirect; swiftshader_indirect drew map text as blue blocks; try swiftshader, angle_indirect or host where available) . A separate text-probe job (workflow) can run the scenario with another mode.
# Network: the guest resolves DNS normally (the public map style tiles.openfreemap.org must load). EMU_DNS=<ip> forces a DNS server
# (127.0.0.1 blackholes every hostname). The production API host is kept out by the bundle check, not by the network.
set -u
AVD="$1"; LOG="$2"
BOOT_TIMEOUT="${BOOT_TIMEOUT:-420}"

start() {
  : > "$LOG"
  nohup emulator -avd "$AVD" -no-window -no-audio -no-boot-anim -no-snapshot \
    -gpu "${EMU_GPU:-swangle_indirect}" -accel on -memory "${EMU_MEMORY:-3072}" -netdelay none -netspeed full \
    ${EMU_DNS:+-dns-server "$EMU_DNS"} >> "$LOG" 2>&1 &
  echo $! > emulator.pid
}
wait_boot() {
  local end=$((SECONDS + BOOT_TIMEOUT))
  timeout 120 adb wait-for-device || return 1
  while [ $SECONDS -lt $end ]; do
    if [ "$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = "1" ] && adb shell pm path android >/dev/null 2>&1; then return 0; fi
    kill -0 "$(cat emulator.pid)" 2>/dev/null || { echo "emulator process died"; return 1; }
    sleep 5
  done
  return 1
}

for attempt in 1 2; do
  echo "boot attempt $attempt"
  adb kill-server >/dev/null 2>&1; adb start-server >/dev/null 2>&1
  start
  if wait_boot; then
    sleep 10
    adb shell input keyevent 82 || true
    adb shell settings put global window_animation_scale 0 || true
    adb shell settings put global transition_animation_scale 0 || true
    adb shell settings put global animator_duration_scale 0 || true
    echo "booted in attempt $attempt"
    exit 0
  fi
  echo "boot failed; emulator log tail:"; tail -n 30 "$LOG"
  adb emu kill >/dev/null 2>&1 || true
  kill "$(cat emulator.pid)" 2>/dev/null || true
  sleep 5
done
exit 1
