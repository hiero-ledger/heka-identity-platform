#!/usr/bin/env bash
# Runs one spec file on the CI emulator: installs the wallet, starts Appium, runs the tests.
# Called by .github/workflows/heka-wallet-playwright.yml inside the emulator step.
# Usage: scripts/ci-run.sh <spec name, e.g. issuance> <path to the APK>
set -euo pipefail

spec=$1
apk=$(realpath "$2")
cd "$(dirname "$0")/.."
# Not in test-results/: Playwright empties that folder when it starts.
mkdir -p ci-logs

echo "Installing $apk"
adb install -r -g "$apk"

# No "<app> isn't responding" or crash dialogs over the wallet: the slow CI emulator shows them for
# the system launcher after boot. The tests also tap Wait if one still appears.
adb shell settings put global hide_error_dialogs 1
adb shell settings put secure anr_show_background 0

# The device log, to see whether the wallet crashed or hung (e.g. a start that never shows a screen).
adb logcat -c
adb logcat -v time > ci-logs/logcat.txt 2>&1 &
logcat_pid=$!

echo 'Starting Appium'
appium --port 4723 --log-level info --log ci-logs/appium.log > /dev/null 2>&1 &
appium_pid=$!
trap 'kill "$appium_pid" "$logcat_pid" 2>/dev/null || true' EXIT
for _ in $(seq 1 30); do
  curl -sf -o /dev/null http://127.0.0.1:4723/status && break
  sleep 2
done
curl -sf -o /dev/null http://127.0.0.1:4723/status || { echo 'Appium did not start'; tail -n 50 ci-logs/appium.log; exit 1; }

npx playwright test "tests/$spec.spec.ts"
