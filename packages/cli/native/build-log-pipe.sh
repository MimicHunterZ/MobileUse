#!/usr/bin/env bash
set -euo pipefail

dist=$1
source_dir=$(dirname "$0")
include=${NODE_INCLUDE_DIR:-$(node -p 'require("node:path").resolve(process.execPath, "../../include/node")')}
if [[ ! -f "$include/node_api.h" ]]; then
  echo 'Building Linux log pipe support requires Node.js headers (NODE_INCLUDE_DIR)' >&2
  exit 1
fi
flags=(-O2 -Wall -Wextra -Werror -fPIC -shared -I "$include" "$source_dir/log-pipe.c")
if [[ $(uname -s) == Linux ]]; then
  "${CC:-cc}" "${flags[@]}" -o "$dist/mobileuse-log-pipe-$(node -p process.arch).node"
  exit 0
fi

# The macOS release bundles every official Linux architecture without linking a target libc.
if [[ -z ${LLVM_BIN:-} ]]; then
  prefix=$(brew --prefix)
  for bin in "$prefix"/opt/llvm{,@*}/bin; do
    if [[ -x "$bin/clang" ]]; then
      LLVM_BIN=$bin
      break
    fi
  done
fi
: "${LLVM_BIN:?Packing the CLI requires LLVM Clang and LLD}"
for spec in x64:x86_64 arm64:aarch64 ppc64:powerpc64le s390x:s390x; do
  "$LLVM_BIN/clang" --target="${spec#*:}-linux-gnu" "${flags[@]}" \
    -ffreestanding -nostdlib -fuse-ld=lld -Wl,-z,now,-z,relro,-z,max-page-size=65536 \
    -o "$dist/mobileuse-log-pipe-${spec%:*}.node"
done
