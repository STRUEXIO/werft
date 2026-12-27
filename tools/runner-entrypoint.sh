#!/bin/sh
set -eu
umask 077
case "$RUNNER_KIND" in
  mock|codex) ;;
  *) exit 2 ;;
esac
case "${1:-serve}" in
  login)
    [ "$RUNNER_KIND" = codex ] || exit 2
    exec codex login --device-auth ;;
  pair|serve)
    export WERFT_RUNNER_MODE="${1:-serve}"
    if [ "$RUNNER_KIND" = codex ]; then codex login status; fi
    exec node "/opt/werft/werft-$RUNNER_KIND-runner.mjs" "$WERFT_RUNNER_URL" "/state/device/$RUNNER_KIND" ;;
  *) echo 'Expected pair, serve or login' >&2; exit 2 ;;
esac
