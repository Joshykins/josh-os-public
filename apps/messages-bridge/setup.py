"""Initialize a private, single-user Matrix instance and bridge on loopback."""
from pathlib import Path
import os
import subprocess
import sys
import yaml

base = Path(__file__).resolve().parent
binary = base / "dist/josh-messages"
directory = Path(os.environ.get("JOSH_MESSAGES_HOME", base / ".data/private")).resolve()
domain = "messages.localhost"
owner = "@owner:" + domain
if not binary.is_file():
    sys.exit("Build the bridge first with ./build.sh")
os.umask(0o077)
directory.mkdir(parents=True, exist_ok=True)
os.chdir(directory)
if any(directory.iterdir()):
    sys.exit("Use an empty private directory. Existing files were left alone.")

def run(*args):
    subprocess.run(args, check=True)

def save(name, value):
    Path(name).write_text(yaml.safe_dump(value, sort_keys=False, width=4096))

run(sys.executable, "-m", "synapse.app.homeserver", "--generate-config",
    "-H", domain, "-c", "homeserver.yaml", "--report-stats=no")
run(binary, "-e", "-c", "config.yaml")
config = yaml.safe_load(Path("config.yaml").read_text())
config["network"]["device_meta"]["os"] = "Josh OS"
config["network"]["initial_chat_sync_count"] = 0
config["bridge"]["permissions"] = {owner: "admin"}
# Keep Google conversations out of Matrix rooms. Only Josh OS reads them.
config["bridge"]["portal_create_filter"].update(mode="allow", list=[])
config["bridge"]["personal_filtering_spaces"] = False
config["homeserver"].update(address="http://127.0.0.1:18008", domain=domain)
config["database"].update(type="sqlite3-fk-wal", uri="file:bridge.db?_txlock=immediate")
config["appservice"].update(hostname="127.0.0.1", port=29336, address="http://127.0.0.1:29336", public_address="http://127.0.0.1:29336")
config["appservice"]["bot"]["avatar"] = ""
config["logging"] = dict(min_level="warn", writers=[dict(type="stdout", format="json")])
save("config.yaml", config)
run(binary, "-g", "-c", "config.yaml", "-r", "registration.yaml")
server = yaml.safe_load(Path("homeserver.yaml").read_text())
server.update(
    listeners=[dict(port=18008, bind_addresses=["127.0.0.1"], type="http",
                    resources=[dict(names=["client"], compress=False)])],
    app_service_config_files=[str(directory / "registration.yaml")],
    enable_registration=False, allow_guest_access=False, federation_domain_whitelist=[],
    trusted_key_servers=[], suppress_key_server_warning=True, enable_metrics=False,
    url_preview_enabled=False, allow_public_rooms_over_federation=False,
    public_baseurl="http://127.0.0.1:18008/",
)
save("homeserver.yaml", server)
Path(".initialized").touch()
print("Initialized private bridge in", directory)
