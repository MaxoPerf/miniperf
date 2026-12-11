"""Record actual python -m pip install invocations in the local wheel fixture."""
import json
import os
import sys


def observe(event, args):
    if event == "cpython.run_module" and args == ("pip",) and sys.argv[1:2] == ["install"]:
        with open(os.environ["PIP_FIXTURE_CALLS"], "a", encoding="utf-8") as target:
            target.write(json.dumps(sys.argv[2:]) + "\n")


sys.addaudithook(observe)
