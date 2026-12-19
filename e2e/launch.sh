#!/bin/sh
set -eu
# tsdown replaces the shared dist directory, and iOS discovery can attach to other booted simulators.
mkdir -p artifacts
case "$(uname -s)" in
  Darwin) exec lockf -k artifacts/runner.lock node e2e/run.ts "$@" ;;
  Linux) exec flock artifacts/runner.lock node e2e/run.ts "$@" ;;
  *) exec node e2e/run.ts "$@" ;;
esac
