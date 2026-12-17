#!/bin/sh
set -eu
umask 077
base=$(CDPATH='' cd "$(dirname "$0")" && pwd)
cd "${JOSH_MESSAGES_HOME:-$base/.data/private}"
export JOSH_MESSAGES_DATA="$PWD/phone"
case "${1:-}" in
    invite|revoke) exec "$base/dist/josh-messages" "$1" ;;
    *) echo 'Use invite or revoke' >&2; exit 1 ;;
esac
