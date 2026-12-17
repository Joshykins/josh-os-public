#!/bin/sh
set -eu
umask 077
cd "$(dirname "$0")"
# setup.py refuses to overwrite partial or unknown state. Never start a
# partially generated configuration with upstream defaults.
if [ ! -f "$JOSH_MESSAGES_HOME/.initialized" ]; then
    python3 setup.py
fi
child=
trap 'if [ -n "$child" ]; then kill "$child" 2>/dev/null || true; wait "$child" || true; fi; exit 0' TERM INT
while :; do
    ./start.sh &
    child=$!
    wait "$child" || true
    echo "Messages bridge stopped, restarting in 10 seconds" >&2
    sleep 10 &
    child=$!
    wait "$child"
done
