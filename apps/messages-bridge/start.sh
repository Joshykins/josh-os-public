#!/bin/sh
set -eu
umask 077
base=$(CDPATH='' cd "$(dirname "$0")" && pwd)
cd "${JOSH_MESSAGES_HOME:-$base/.data/private}"
export JOSH_MESSAGES_OWNER='@owner:messages.localhost'
export JOSH_MESSAGES_DATA="$PWD/phone"
synapse_homeserver -c homeserver.yaml &
synapse=$!
bridge=
stop() {
    if [ -n "$bridge" ]; then kill "$bridge" 2>/dev/null || true; fi
    kill "$synapse" 2>/dev/null || true
    wait || true
}
trap stop EXIT
trap 'exit 0' TERM INT
attempts=0
until curl -sf --max-time 2 http://127.0.0.1:18008/health >/dev/null; do
    kill -0 "$synapse"
    attempts=$((attempts+1))
    [ "$attempts" -lt 60 ] || exit 1
    sleep 1
done
"$base/dist/josh-messages" -c config.yaml -r registration.yaml &
bridge=$!
while kill -0 "$bridge" && kill -0 "$synapse"; do sleep 2; done
exit 1
