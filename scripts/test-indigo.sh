#!/usr/bin/env bash
set -euo pipefail

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT

xcrun --sdk macosx clang -mmacosx-version-min=15.6 -fobjc-arc -Wall -Wextra -Werror \
  -framework Foundation "$root/packages/mobileuse-daemon/native/indigo.test.m" \
  "$root/packages/mobileuse-daemon/native/indigo-gesture.m" \
  "$root/packages/mobileuse-daemon/native/dtuhid.m" -o "$scratch/indigo-test"
"$scratch/indigo-test" | tee "$scratch/output"
# A lost acknowledgement and a rejected MOVE need different receipts even if UP succeeds.
diff -u <(printf '%s\n' failed_released failed_released released) \
  <(grep -E '^(failed_)?released$' "$scratch/output")
