"""Render the published tags at build time, without a client-side API call."""
from datetime import date
from pathlib import Path
import json
import subprocess

from jinja2 import Environment, FileSystemLoader
from syntax import highlight

def command(version=''):
    package = '@maxoperf/miniperf' + ('@' + version if version else '')
    return highlight(f'<pre><code class="language-bash">npm install -g {package}</code></pre>')

def render_releases(out, mp):
    rows = json.loads(subprocess.check_output(
        ['node', 'scripts/ci/release-notes.mjs', 'history'], cwd=mp, text=True))
    for row in rows:
        row['label'] = date.fromisoformat(row['date']).strftime('%B %-d, %Y')
        row['command'] = command(row['version'])
        row['groups'] = {}
        for change in row['changes']:
            if 'pr' in change:
                change['prs'] = [change['pr']]
            row['groups'].setdefault(change['group'], []).append(change)
    env = Environment(loader=FileSystemLoader(Path(__file__).parent), autoescape=True)
    page = env.get_template('releases.template').render(releases=rows, install=command())
    (out/'releases').mkdir()
    (out/'releases/index.html').write_text(page)
    return rows[0]['version']
