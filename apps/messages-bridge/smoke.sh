#!/bin/sh
# An isolated, temporary Matrix account only. No Google login or actual chats.
set -eu
cd "$(dirname "$0")"
umask 077
# Keep the Unix socket within macOS's 104-byte path limit.
root=$(mktemp -d /tmp/josh-messages.XXXXXXXX)
pid=
cleanup() {
    if [ -n "$pid" ]; then
        kill "$pid" 2>/dev/null || true
        wait "$pid" || true
    fi
    rm -rf "$root"
}
trap cleanup EXIT
trap 'exit 1' TERM INT
export JOSH_MESSAGES_HOME="$root/runtime"
export JOSH_MESSAGES_LISTEN=127.0.0.1:29341
python3 - <<'PY'
import socket
for port in (18008,29336,29341):
    with socket.socket() as test:
        test.setsockopt(socket.SOL_SOCKET,socket.SO_REUSEADDR,1)
        test.bind(("127.0.0.1",port))
PY
python3 setup.py >"$root/setup.log"
./start.sh >"$root/run.log" 2>&1 &
pid=$!
attempts=0
until curl -fs --max-time 2 http://127.0.0.1:29341/healthz >/dev/null; do
    kill -0 "$pid"
    attempts=$((attempts+1))
    [ "$attempts" -lt 75 ] || exit 1
    sleep 1
done
python3 - <<'PY'
from pathlib import Path
import http.client, json, os, secrets, socket, subprocess, urllib.request as req, urllib.error

home = Path(os.environ["JOSH_MESSAGES_HOME"])
matrix = "http://127.0.0.1:18008/_matrix/client/v3/"
bridge = "http://127.0.0.1:29336/_matrix/provision/v3/"
phone = "http://127.0.0.1:29341/v1/"

def request(url, token=None, body=None, expected=200):
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = "Bearer " + token
    data = json.dumps(body).encode() if body else None
    try:
        response = req.urlopen(req.Request(url, headers=headers, data=data), timeout=8)
    except urllib.error.HTTPError as error:
        response = error
    with response:
        if response.status != expected:
            raise RuntimeError(f"Unexpected status {response.status}")
        return json.load(response)

# Only the local Josh OS server should be able to reach this listener.
path = home / "phone" / "linked" / "linked.sock"
assert path.is_socket() and path.stat().st_mode & 0o777 == 0o600
for method, route, expected in [("GET","status",200), ("POST","pair",503), ("GET","chats",503)]:
    with socket.socket(socket.AF_UNIX) as client:
        client.settimeout(5)
        client.connect(str(path))
        conn = http.client.HTTPConnection("localhost")
        conn.sock = client
        conn.request(method, "/api/gm/" + route, b"{}" if method == "POST" else None)
        with conn.getresponse() as res:
            assert res.status == expected and res.getheader("Cache-Control") == "no-store"
            if route == "status":
                assert json.load(res)["state"] == "offline"
request("http://127.0.0.1:29341/api/gm/status", expected=404)
pw = secrets.token_urlsafe(36)
subprocess.run(["register_new_matrix_user", "-c", str(home / "homeserver.yaml"), "-u", "owner",
                "--no-admin", "--password-file", "/dev/stdin", "http://127.0.0.1:18008"],
               input=pw, text=True, check=True, stdout=subprocess.DEVNULL)
owner = request(matrix + "login", body=dict(type="m.login.password",
                identifier=dict(type="m.id.user", user="owner"), password=pw))["access_token"]
flows = request(bridge + "login/flows?user_id=%40owner%3Amessages.localhost", owner)
assert "google" in json.dumps(flows).lower()
request(matrix + "logout", owner, {"all": False})
code = subprocess.check_output(["./phone.sh", "invite"], text=True).split()[-1].replace("-", "")
device = secrets.token_hex(32)
assert request(phone + "pair", device, {"code":code}, 409)["state"] == "login"
subprocess.run(["./phone.sh", "revoke"], check=True)
assert request(phone + "pair", device, {"code":code}, 403)["state"] == "expired"
assert request(phone + "messages", device, {"op":"changes"}, 401)["state"] == "denied"
print("Private service, owner login, Google flow discovery and unpaired denial passed.")
PY
