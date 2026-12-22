"""Offline Docker Compose probe with a private rootless Podman service and process double."""
import argparse
import json
import os
from pathlib import Path
import subprocess as sp
import sys
import tempfile
import time

from guest import bundle, project, runtimes


def run(args, tmp):
    root = tmp/"root"
    project(root/"app")
    bundle(root, None, runtimes(args.artifacts, tmp))
    sp.run(["chmod", "-R", "a+rX", root], check=True)
    archive = tmp/"fixture.tar"
    sp.run(["tar", "--owner=0", "--group=0", "-cf", archive, "-C", root, "."], check=True)
    for d in ("home", "run"):
        (tmp/d).mkdir(mode=0o700)
    address = "unix://" + str(tmp/"run/api.sock")
    env = dict(PATH="/usr/bin", HOME=str(tmp/"home"), XDG_RUNTIME_DIR=str(tmp/"run"),
               DOCKER_CONFIG=str(tmp/"home/docker"), DOCKER_HOST=address)
    podman = ["podman", "--root", str(tmp/"store"), "--runroot", str(tmp/"run/storage"),
              "--storage-driver=vfs", "--cgroup-manager=cgroupfs", "--events-backend=file"]
    image = "localhost/terminal-fixture:local"
    def command(cmd, **options):
        return sp.run(cmd, env=env, cwd=tmp, check=True, **options)
    command(podman + ["import", archive, image], stdout=sys.stderr)
    # The only writable locations are ephemeral. No host mounts or Docker context.
    probe = dict(image=image, pull_policy="never", network_mode="none",
                 working_dir="/app", cap_drop=["ALL"], security_opt=["no-new-privileges"],
                 tmpfs=["/tmp:exec,mode=1777"], environment=dict(
                     PATH="/usr/bin", LANG="C.UTF-8", HOME="/tmp", DENO_DIR="/tmp/cache",
                     DENO_NO_UPDATE_CHECK="1", PYTHONDONTWRITEBYTECODE="1"),
                 user="1000:1000", entrypoint=["/usr/bin/bash", "-ec"])
    probe["command"] = [
        "python3 -c 'import shutil; shutil.copytree(\"/deps\", \"/tmp/cache\")' && "
        f"for n in 500 5000; do python3 -u tests/terminal/benchmark.py {args.launches} "
        f"{args.updates} {args.idle} $$n paged; done"]
    (tmp/"compose.json").write_text(json.dumps(dict(services=dict(probe=probe))))
    compose = ["docker-compose", "-p", "terminalqa", "-f", "compose.json"]
    with sp.Popen(podman + ["system", "service", "--time=0", address], cwd=tmp,
                  env=env, stdout=sys.stderr) as api:
        try:
            for _ in range(200):
                if (tmp/"run/api.sock").is_socket():
                    break
                if api.poll() is not None:
                    raise RuntimeError("Private API exited")
                time.sleep(.05)
            else:
                raise TimeoutError("Private API unavailable")
            print(json.dumps(dict(profile="rootless Compose, synthetic paged process",
                                  network=False, mounts=False, cli=False)), flush=True)
            command(compose + ["run", "--rm", "--no-deps", "-T", "probe"])
        finally:
            api.terminate()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--artifacts", type=Path)
    parser.add_argument("--launches", type=int, default=30)
    parser.add_argument("--updates", type=int, default=100)
    parser.add_argument("--idle", type=int, default=60)
    args = parser.parse_args()
    if os.getuid() == 0 or min(args.launches, args.updates, args.idle) < 1:
        parser.error("Use positive counts and an unprivileged host user")
    with tempfile.TemporaryDirectory(dir="/tmp") as directory:
        run(args, Path(directory))
