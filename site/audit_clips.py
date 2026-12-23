#!/usr/bin/env python3
"""Audit every recorded clip under site/assets against site/captures.json.

    python3 site/audit_clips.py [--require-build SHA] [--site BUILT_SITE]

Without --site the site is built into a temporary folder, to read the commands its pages show.

Checks, per clip: gif and png exist and match their recorded SHA-256; every GIF frame decodes, is not blank and
has the manifest size; the recorded command/output carry no local path, user, key or old product name; and the
text each frame actually shows (read back cell by cell with the recorder's own font; not the hero
browser film) carries none of those either; and the
`build` stamp written by site/record.py names a commit descended from the required build. The default
accepts both histories of the terminal redesign and the exact records imported in the public squash.

A clip must also show what it claims: a command with a test file ends in a run recorded in the live
dashboard, all clips come from one build, each page that shows a clip shows its command, and no clip
shows a real agent being checked. Exit 1 on any finding.
"""
from __future__ import annotations
import collections, functools, hashlib, html, json, re, subprocess, sys, tempfile
from pathlib import Path
from PIL import Image, ImageSequence

from record import STYLE_TEXT, STYLE_TUI, render

SITE = Path(__file__).resolve().parent
ROOT = SITE.parent
REDESIGN = '1fe4178'
PUBLIC_REDESIGN = '634125862d6f46e49b25907c94a601eac4309817'
# The documentation squash also imported one recording from the original history.
PUBLIC_ARCHIVE = 'b197167e80cd439e4e7686f6dee0797f6977e98b'
# Paths, user names, secrets and retired product names (spelled in pieces so this file stays clean).
LEAKS = re.compile(r'/home/|/Users/|/root\b|/var/tmp|miniperf-record|speedy|maxoperf-bot|' + 'blaze' + 'meter|tau' + 'rus|\\b' + 'bz' + 't\\b|'
                   r'[A-Za-z0-9_-]{24,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{10,}|(?:token|secret|key)=\S{8,}', re.I)


def folder_of(key: str) -> Path:
    return SITE / 'assets' if key in ('compile', 'hero') and (SITE / 'assets' / f'{key}.gif').is_file() else SITE / 'assets' / 'tours'


def contains(build: str, base: str, repo: Path = ROOT) -> bool:
    baselines = (base, PUBLIC_REDESIGN) if base == REDESIGN else (base,)
    return any(subprocess.run(['git', '-C', str(repo), 'merge-base', '--is-ancestor', commit, build],
                              capture_output=True).returncode == 0 for commit in baselines)


@functools.cache
def committed(commit: str, repo: Path) -> int:
    """Commit time. A squash merge removes the ancestry between the builds of two pull requests, not their dates."""
    result = subprocess.run(['git', '-C', str(repo), 'show', '-s', '--format=%ct', commit + '^{commit}'], capture_output=True, text=True)
    return int(result.stdout) if result.returncode == 0 else 0


@functools.cache
def capture_manifest(repo: Path, commit: str) -> dict:
    result = subprocess.run(['git', '-C', str(repo), 'show', commit + ':site/captures.json'], capture_output=True)
    return json.loads(result.stdout) if result.returncode == 0 else {}


# Printed when MiniPerf tries or picks an agent installed on the recording machine.
AGENT = re.compile(r'Checking (?:codex|claude|cursor-agent|cursor|agy)\b|detected on PATH as')
# Commands that read, write or publish a test file without running a test.
NO_RUN = re.compile(r'miniperf (?:doctor|init|record|ai|plugin|sdk|inspect|secret|cloud|project|mcp|--version)\b')
TEST_FILE = re.compile(r'\.(?:ya?ml)\b')
RESULTS = re.compile(r'^Results: ', re.M)


def command_of(key: str, captures: dict) -> str:
    row = captures[key]
    return row.get('command') or '\n'.join(captures.get(source, {}).get('command', '') for source in row.get('sequence', ()))


def runs_a_test(key: str, command: str) -> bool:
    """A clip of a test file: it names a YAML file, or it is the clip of an example or an engine."""
    if not TEST_FILE.search(command) and not key.startswith(('executor-', 'terminal-')):
        return False
    return key.startswith(('example-', 'executor-', 'terminal-')) or not all(
        NO_RUN.search(line) for line in logical(command) if 'miniperf ' in line)


def logical(text: str) -> list[str]:
    """Shell lines with continuations joined and runs of spaces made one."""
    return [' '.join(line.split()) for line in re.sub(r'\\\n', ' ', text).split('\n') if line.strip()]


def page_code(text: str, markdown: bool = False) -> str:
    """The commands a page shows: its code blocks, without the clip's own transcript."""
    if markdown:
        blocks = re.findall(r'^```[^\n]*\n(.*?)^```', text, re.M | re.S)
    else:
        text = re.sub(r'<details class="transcript">.*?</details>', '', text, flags=re.S)
        blocks = [html.unescape(re.sub(r'<[^>]+>', '', block)) for block in re.findall(r'<pre[^>]*>(.*?)</pre>', text, re.S)]
    return '\n'.join(line for block in blocks for line in logical(block))


def pages_of(site: Path, repo: Path = ROOT) -> dict[str, dict[str, str]]:
    """{clip: {page: the commands it shows}} for the built site and the Markdown read on GitHub."""
    tracked = subprocess.run(['git', '-C', str(repo), 'ls-files', '*.md'], capture_output=True, text=True, check=True).stdout.split('\n')
    sources = [(p.relative_to(site).as_posix(), p, False) for p in sorted(site.rglob('*.html'))]
    sources += [(name, repo / name, True) for name in tracked if name and not name.startswith(('site/', 'tasks/'))]
    out: dict[str, dict[str, str]] = collections.defaultdict(dict)
    for name, path, markdown in sources:
        text = path.read_text()
        text_without_meta = re.sub(r'<meta [^>]*>', '', text)   # a social preview image is not a clip on the page
        for key in set(re.findall(r'(?:tours|assets)/([a-z0-9-]+)\.(?:gif|png|mp4|webm)|data-motion="[^"]*/([a-z0-9-]+)"', text_without_meta)):
            clip = next(filter(None, key))
            # The home page shows the hero video alone; the guide it links to shows the commands.
            if not (clip == 'hero' and name in ('index.html', 'signal/index.html')):
                out[clip][name] = page_code(text, markdown)
    return out


SPILL = 3  # top pixel rows of a cell that descenders from the line above reach into


def ink(cell: Image.Image) -> int:
    """Bit mask of the pixels that stand out from the cell's background (its commonest colour)."""
    px = list(zip(*[iter(cell.tobytes())] * 3))
    bg = max(set(px), key=px.count)
    far = [sum(abs(a - b) for a, b in zip(p, bg)) for p in px]
    cut = max(max(far) * .45, 30)
    return sum(1 << i for i, v in enumerate(far) if v > cut)


@functools.cache
def glyphs(style) -> dict[int, str]:
    out = {}
    for code in range(33, 127):
        for weight in ('', '\x1b[1m', '\x1b[2m'):
            box = (style.padx, style.pady + SPILL, style.padx + style.cw, style.pady + style.ch)
            out.setdefault(ink(render([weight + chr(code)], style, 1).crop(box)), chr(code))
    return out


@functools.cache
def char_of(data: bytes, style) -> str:
    mask = ink(Image.frombytes('RGB', (style.cw, style.ch - SPILL), data))
    if not mask:
        return ' '
    best = min(glyphs(style), key=lambda g: (g ^ mask).bit_count())
    return glyphs(style)[best] if (best ^ mask).bit_count() <= max(6, mask.bit_count() // 4) else ' '


def frame_text(rgb: Image.Image) -> str:
    """What a terminal frame shows, ASCII only; empty for frames the recorder did not draw from a terminal."""
    style = next((s for s in (STYLE_TEXT, STYLE_TUI) if rgb.width == s.w), None)
    if not style:
        return ''
    return '\n'.join(''.join(char_of(rgb.crop((x, y + SPILL, x + style.cw, y + style.ch)).tobytes(), style)
                             for x in range(style.padx, style.w - style.cw + 1, style.cw)).rstrip()
                     for y in range(style.pady, rgb.height - style.ch + 1, style.ch))


def frame_findings(path: Path, size, seen: list[str]) -> list[str]:
    out = []
    with Image.open(path) as im:
        n = 0
        for n, fr in enumerate(ImageSequence.Iterator(im), 1):
            rgb = fr.convert('RGB')
            if list(size) != list(rgb.size):
                out.append(f'frame {n} is {rgb.size}, manifest says {tuple(size)}')
            lo, hi = rgb.convert('L').getextrema()
            if hi - lo < 8:
                out.append(f'frame {n} is blank (luma range {lo}-{hi})')
            seen.append(frame_text(rgb))
            m = LEAKS.search(seen[-1])
            if m:
                out.append(f'frame {n} shows {m[0]!r}')
        if n == 0:
            out.append('no frames')
    return out


def audit(captures: dict, require_build: str = REDESIGN, folder=folder_of, repo: Path = ROOT, pages=None) -> dict[str, list[str]]:
    findings: dict[str, list[str]] = {}
    builds = collections.Counter(row['build'] for row in captures.values() if row.get('build'))
    common = builds.most_common(1)[0][0] if builds else None
    for key, row in captures.items():
        f, screens = [], []
        d = folder(key)
        text = row.get('view') == 'text'   # a command after which nothing can run: highlighted text, no media
        for ext in () if text else ('gif', 'png'):
            p = d / f'{key}.{ext}'
            if not p.is_file():
                f.append(f'{p.name} missing')
            elif hashlib.sha256(p.read_bytes()).hexdigest() != row.get(ext):
                f.append(f'{p.name} does not match its recorded SHA-256 (edited after recording)')
        if (d / f'{key}.gif').is_file() and row.get('size'):
            f += frame_findings(d / f'{key}.gif', row['size'], screens)
        m = LEAKS.search(row.get('command', '') + '\n' + row.get('output', ''))
        if m:
            f.append(f'recorded text leaks {m[0]!r}')
        b = row.get('build')
        if not b:
            f.append('no build stamp: not proven to come from a post-redesign build')
        elif not contains(b, require_build, repo):
            # Public clones omit the original commits. Only grandfather the exact imported record.
            if require_build != REDESIGN or capture_manifest(repo, PUBLIC_ARCHIVE).get(key) != row:
                f.append(f'build {b[:9]} does not contain {require_build}')
        if b and (key.startswith('example-ai-flow-control-') or key in ('native-control-export', 'native-control-launch')):
            source = capture_manifest(repo, b).get(key, {})
            if not source.get('command') or source['command'] != row.get('command'):
                f.append(f'build {b[:9]} does not include the recorded command for {key}')
        command = command_of(key, captures)
        if not text and runs_a_test(key, command) and not (row.get('view') == 'dashboard' and RESULTS.search(row.get('output', ''))):
            f.append('no finished run in the live dashboard for a command with a test file')
        if b and b != common and not committed(b, repo) >= committed(common, repo):
            f.append(f'build {b[:9]} is older than the build of the other clips ({common[:9]})')
        missing = [page for page, code in sorted((pages or {}).get(key, {}).items())
                   if not set(logical(command)) <= set(code.split('\n'))]
        if missing:
            f.append('command is not shown on ' + ', '.join(missing))
        if m := AGENT.search('\n'.join([row.get('output', ''), *screens])):
            f.append(f'shows a real agent being checked: {m[0]!r}')
        if f:
            findings[key] = f
    return findings


def main():
    args = sys.argv[1:]
    req = args[args.index('--require-build') + 1] if '--require-build' in args else REDESIGN
    captures = json.loads((SITE / 'captures.json').read_text())
    with tempfile.TemporaryDirectory() as temporary:
        if '--site' in args:
            site = Path(args[args.index('--site') + 1])
        else:
            site = Path(temporary) / 'site'
            subprocess.run([sys.executable, str(SITE / 'build.py'), str(site)], check=True, capture_output=True, cwd=ROOT)
        found = audit(captures, req, pages=pages_of(site))
    for k, fs in sorted(found.items()):
        for x in fs:
            print(f'{k}: {x}')
    print(f'Audited {len(captures)} clips: {len(captures) - len(found)} clean, {len(found)} with findings')
    sys.exit(1 if found else 0)


if __name__ == '__main__':
    main()
