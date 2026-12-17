#!/bin/sh
# Container entrypoint.
#
# The first time this runs on a volume that still holds the previous app's
# database, it keeps a copy of that database, moves the data into the new
# one, and leaves a marker so it never does it again. After that it only
# starts the server. The old database is only ever read.
set -e

NEW="${JOSH_OS_DB:-/data/josh-os-v2.db}"
DONE=/data/.moved-to-v2
KEEP=/data/backup-before-v2


if [ ! -f "$DONE" ]; then
  # The previous app's database, wherever on the volume it was kept.
  OLD=""
  for candidate in /data/josh-os.db $(find /data -maxdepth 3 -name 'josh-os.db' -not -path "$KEEP/*" 2>/dev/null); do
    if [ -f "$candidate" ]; then OLD="$candidate"; break; fi
  done

  if [ -n "$OLD" ]; then
    echo "moving the previous app's data from $OLD"
    mkdir -p "$KEEP"
    for file in "$OLD" "$OLD-wal" "$OLD-shm"; do
      if [ -f "$file" ] && [ ! -f "$KEEP/$(basename "$file")" ]; then
        cp "$file" "$KEEP/"
      fi
    done
    # A new database made by an earlier start that found nothing to move
    # is set aside, not deleted, so the move starts from empty.
    if [ -f "$NEW" ]; then
      STAMP=$(date +%s)
      for file in "$NEW" "$NEW-wal" "$NEW-shm"; do
        if [ -f "$file" ]; then mv "$file" "$KEEP/set-aside-$STAMP-$(basename "$file")"; fi
      done
    fi
    node migrate.js --from "$OLD" --to "$NEW"
    touch "$DONE"
  else
    echo "no previous database found on the volume; nothing to move"
  fi
fi

if [ -z "${JOSH_MESSAGES_PORT:-}" ]; then exec node index.js; fi

# Keep the app available even if initialization or a bridge restart fails.
# Never pass the app token or Railway environment to the connector.
(
  if [ ! -e "$JOSH_MESSAGES_HOME" ]; then
    install -d -m 0700 -o messages -g messages "$JOSH_MESSAGES_HOME"
  fi
  exec setpriv --reuid=messages --regid=messages --clear-groups --no-new-privs \
    env -i PATH="$PATH" HOME="$JOSH_MESSAGES_HOME" JOSH_MESSAGES_HOME="$JOSH_MESSAGES_HOME" \
    JOSH_MESSAGES_LISTEN="127.0.0.1:$JOSH_MESSAGES_PORT" sh /app/messages-bridge/supervise.sh
) &
messages=$!
node index.js &
app=$!
trap 'kill "$app" 2>/dev/null || true' TERM INT
status=0
wait "$app" || status=$?
kill "$messages" 2>/dev/null || true
wait "$messages" 2>/dev/null || true
wait "$app" 2>/dev/null || true
exit "$status"
