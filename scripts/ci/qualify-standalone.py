"""Exercise the shipped container and its offline checkout recording."""

import json
import subprocess
import sys
import uuid


def docker(*args, expected=0):
    result = subprocess.run(["docker", *args], text=True, capture_output=True, timeout=90)
    if result.returncode != expected:
        raise RuntimeError(f"docker returned {result.returncode}, expected {expected}\n{result.stderr}\n{result.stdout}")
    return result.stdout.strip()


def qualify(image):
    volume = "miniperf-checkout-" + uuid.uuid4().hex
    docker("volume", "create", volume)
    try:
        options = ["run", "--rm", "--network", "none", "--read-only", "--cap-drop", "ALL",
                   "--tmpfs", "/tmp:rw,nosuid,nodev", "--volume", volume + ":/work"]
        uid = int(docker(*options, "--entrypoint", "id", image, "-u"))
        if uid == 0:
            raise RuntimeError("The standalone runner started as root")
        docker(*options, image, "-n", "-o", "settings.artifacts-dir=/work/results",
               "/opt/miniperf/examples/checkout/run.yml", expected=3)
        views = {}
        for outcome, count, p95 in [("all", 20, 44), ("passed", 19, 44), ("failed_assertion", 1, 186)]:
            observed = json.loads(docker(*options, image, "inspect", "/work/results", f"--filter={outcome}"))
            summary = observed["summary"]
            if (observed["filter"], summary["count"], summary["p95Ms"]) != (outcome, count, p95):
                raise ValueError(f"{outcome} inspection returned {observed}")
            views[outcome] = {"count": count, "p95Ms": p95}
        return {"configuration": {"uid": uid, "network": "none", "rootfs": "read-only"},
                "criteria_exit": 3, "views": views}
    finally:
        docker("volume", "rm", volume)


if __name__ == "__main__":
    print(json.dumps(qualify(sys.argv[1]), indent=2))
