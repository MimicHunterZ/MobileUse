#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")/../../../.."
tests=sdk/ios/Tests/SnapshotReplay
src=sdk/ios/Sources
out=${1:?output directory}
mkdir -p "$out"
clang -fmodules -fobjc-arc -DDEBUG -I "$src/MobileUseRuntime/include" -c "$src/MobileUseRuntime/MobileUseRuntime.m" -o "$out/runtime.o"
swiftc -swift-version 6 -parse-as-library -D DEBUG -D MOBILEUSE_SINGLE_MODULE -D MOBILEUSE_REPLAY \
  -package-name MobileUse -module-name SnapshotReplay \
  -import-objc-header "$src/MobileUseRuntime/include/MobileUseRuntime.h" \
  "$src"/{MobileUseProtocol,MobileUseCore,MobileUseTransport,MobileUseUIKit,MobileUse}/*.swift \
  "$tests"/{Observation,Scenario,Runtime,UIKit,Host,Replay,Checks}.swift "$out/runtime.o" -o "$out/replay"
