"""Exercise the shipped container and its offline checkout recording."""

import hashlib
import json
from pathlib import Path
import subprocess
import sys
import uuid
from tempfile import TemporaryDirectory


def docker(*args, expected=0):
    result = subprocess.run(["docker", *args], text=True, capture_output=True, timeout=90)
    if result.returncode != expected:
        raise RuntimeError(f"docker returned {result.returncode}, expected {expected}\n{result.stderr}\n{result.stdout}")
    return result.stdout.strip()


def compare_packages(image):
    """Compare the image on disk before starting any process inside it."""
    version = json.loads(Path("package.json").read_text())["version"]
    archive = Path("release", f"maxoperf-miniperf-{version}.tgz")
    with TemporaryDirectory(prefix="miniperf-image-") as work:
        root = Path(work)
        locked = root / "locked"
        subprocess.run(["node", "scripts/locked-runtime.mjs", locked], check=True, timeout=180)
        subprocess.run(["tar", "-xzf", archive, "-C", root], check=True, timeout=60)
        container = docker("create", "--network", "none", "--read-only", image)
        try:
            docker("cp", container + ":/opt/runtime/runtime.json", str(root))
            docker("cp", container + ":/opt/runtime/node_modules/@maxoperf", str(root))
        finally:
            docker("rm", "-v", container)
        if (root / "runtime.json").read_bytes() != (locked / "runtime.json").read_bytes():
            raise ValueError("Image receipt differs from independent offline build")
        hashes = subprocess.check_output([
            "node", "--input-type=module", "-e", """
            import {verifyRuntimeParity} from './scripts/ci/runtime-parity.mjs';
            console.log(JSON.stringify(verifyRuntimeParity(process.argv[1], process.argv[2])));
            """, root / "package", root / "@maxoperf/miniperf"
        ], timeout=60)
        return {"imageId": image, "archiveSha256": hashlib.sha256(archive.read_bytes()).hexdigest(),
                "firstPartySha256": json.loads(hashes)}


def qualify(image):
    image = docker("image", "inspect", "--format", "{{.Id}}", image)
    identity = compare_packages(image)
    volume = "miniperf-checkout-" + uuid.uuid4().hex
    docker("volume", "create", volume)
    try:
        options = ["run", "--rm", "--network", "none", "--read-only", "--cap-drop", "ALL",
                   "--tmpfs", "/tmp:rw,nosuid,nodev", "--volume", volume + ":/work"]
        uid = int(docker(*options, "--entrypoint", "id", image, "-u"))
        if uid == 0:
            raise RuntimeError("The standalone runner started as root")
        def read(path):
            return docker(*options, "--entrypoint", "cat", image, "/opt/runtime/" + path)
        receipt = json.loads(read("runtime.json"))
        if receipt["sourceLockSha256"] != hashlib.sha256(Path("package-lock.json").read_bytes()).hexdigest():
            raise ValueError("Image was built from another source lock")
        lock = read("package-lock.json") + "\n"
        if receipt["runtimeLockSha256"] != hashlib.sha256(lock.encode()).hexdigest():
            raise ValueError("Production lock does not match the receipt")
        check = Path("scripts/ci/image-licenses.mjs").read_text() + (
            "\nconsole.log(JSON.stringify(packagesWithoutLicense("
            "['/opt/runtime/node_modules','/usr/local/lib/node_modules'],'/opt/licenses/third-party')))")
        unlicensed = json.loads(docker(*options, "--entrypoint", "node", image, "--input-type=module", "-e", check))
        if unlicensed:
            raise ValueError("Image packages without a license text: " + ", ".join(unlicensed))
        installed = json.loads(read("node_modules/.package-lock.json"))["packages"]
        cli = "node_modules/@maxoperf/miniperf"
        sdk = cli + "/node_modules/@maxoperf/miniperf-sdk"
        archive = receipt["packages"]["@maxoperf/miniperf"]
        if archive["sha256"] != identity["archiveSha256"] or not archive["integrity"].startswith("sha512-"):
            raise ValueError("Worker archive differs from the reviewed npm package")
        for packages in (installed, json.loads(lock)["packages"]):
            if packages[cli]["integrity"] != archive["integrity"] or not packages[sdk]["inBundle"]:
                raise ValueError("Unverified CLI or missing embedded SDK")
        docker(*options, "--workdir", "/opt/miniperf", "--entrypoint", "node", image,
               "--input-type=module", "-e", """
            import {Client} from '@modelcontextprotocol/sdk/client/index.js';
            import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
            import {readFile} from 'node:fs/promises';
            import assert from 'node:assert/strict';
            const client=new Client({name:'offline',version:'1'});
            try {
              await client.connect(new StdioClientTransport({
                command:process.execPath,args:['dist/cli.js','mcp','--workspace','/work']
              }));
              for(const [name,path] of [['skill','SKILL.md'],['tools','references/tools.md']]){
                const result=await client.readResource({uri:'miniperf://'+name});
                assert.equal(result.contents[0].text,await readFile('agent-skill/'+path,'utf8'));
              }
            } finally { await client.close(); }
        """)
        docker(*options, image, "-n", "-o", "settings.artifacts-dir=/work/results",
               "/opt/miniperf/examples/performance/checkout/run.yml", expected=3)
        views = {}
        for outcome, count, p95 in [("all", 20, 44), ("passed", 19, 44), ("failed_assertion", 1, 186)]:
            observed = json.loads(docker(*options, image, "inspect", "/work/results", f"--filter={outcome}"))
            summary = observed["summary"]
            if (observed["filter"], summary["count"], summary["p95Ms"]) != (outcome, count, p95):
                raise ValueError(f"{outcome} inspection returned {observed}")
            views[outcome] = {"count": count, "p95Ms": p95}
        return {"identity": identity, "runtime": receipt, "configuration": {"uid": uid, "network": "none", "rootfs": "read-only"},
                "criteria_exit": 3, "views": views}
    finally:
        docker("volume", "rm", volume)


if __name__ == "__main__":
    print(json.dumps(qualify(sys.argv[1]), indent=2))
