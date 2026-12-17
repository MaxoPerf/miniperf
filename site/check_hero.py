"""Hero clip check: assets exist, match the recorded hashes and the stored terminal text carries no leak.
Pixel/OCR scanning of a filmed browser is not here (needs an OCR dependency; see TASK-1961 Q4)."""
import hashlib, re, socket
from pathlib import Path

LEAK = re.compile(re.escape(socket.gethostname()) + r'|/home/|/Users/|/root|/var/tmp|miniperf-record|speedy|maxoperf-bot|blaze' + 'meter|tau' + r'rus|(?:token|secret|key)=\S{8,}', re.I)


def hero_problems(hero, tours):
    out = []
    for key, name in (('gif', 'hero.gif'), ('png', 'hero.png')):
        f = Path(tours) / name
        if not f.is_file():
            out.append(name + ' missing')
        elif hashlib.sha256(f.read_bytes()).hexdigest() != hero.get(key):
            out.append(name + ' hash differs from captures.json')
    for name in ('hero.mp4', 'hero.webm'):
        if not (Path(tours) / name).is_file():
            out.append(name + ' missing')
    m = LEAK.search(hero.get('output', ''))
    if m:
        out.append(f'output leaks {m[0]!r}')
    return out
