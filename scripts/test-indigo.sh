#!/usr/bin/env bash
set -euo pipefail

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT

xcrun --sdk macosx clang -mmacosx-version-min=15.6 -fobjc-arc -Wall -Wextra -Werror \
  -framework Foundation "$root/packages/mobileuse-daemon/native/indigo.test.m" \
  "$root/packages/mobileuse-daemon/native/indigo-gesture.m" -o "$scratch/indigo-test"
"$scratch/indigo-test"
