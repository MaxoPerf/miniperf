"""Called by the runner's shell service to observe the effective Python environment."""
import importlib.util
import json
from pathlib import Path
import sys

spec = importlib.util.find_spec('miniperf_pip_fixture')
if spec:
    import miniperf_pip_fixture
    result = {'version': miniperf_pip_fixture.VERSION, 'module': spec.origin}
else:
    result = {'version': None, 'module': None}
Path('probe.json').write_text(json.dumps(result), encoding='utf-8')
