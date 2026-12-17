#!/bin/sh
set -eu
cd "$(dirname "$0")"
if ! command -v go >/dev/null 2>&1; then export PATH="$HOME/.local/share/joshos-go/go/bin:$PATH"; fi
# libgm accepts one handler, already used by the Matrix connector. Give
# the pinned connector a read-only observer in a disposable build directory.
go mod download go.mau.fi/mautrix-gmessages
module=$(go list -mod=readonly -m -f '{{.Dir}}' go.mau.fi/mautrix-gmessages)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cp -R "$module" "$work/upstream"
chmod -R u+w "$work/upstream"
cp go.mod "$work/bridge.mod"
cp go.sum "$work/bridge.sum"
go mod edit -modfile="$work/bridge.mod" -replace="go.mau.fi/mautrix-gmessages=$work/upstream" -replace="os.josh/messages=$PWD/../android/messages"
python3 - "$work/upstream/pkg/connector/handlegmessages.go" <<'PY'
from pathlib import Path
import sys
src=Path(sys.argv[1])
sig="func (gc *GMClient) handleGMEvent(rawEvt any) {"
data=src.read_text()
if data.count(sig)!=1: raise SystemExit("Review upstream event hook")
src.write_text(data.replace(sig,"var JoshObserve func(*GMClient, any)\n\n"+sig+"\nif JoshObserve != nil { JoshObserve(gc, rawEvt) }"))
PY
mkdir -p dist
go build -mod=readonly -modfile="$work/bridge.mod" -tags goolm,joshbridge -trimpath -o dist/josh-messages .
