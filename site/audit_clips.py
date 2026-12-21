#!/usr/bin/env python3
"""Audit every recorded clip under site/assets against site/captures.json.

    python3 site/audit_clips.py [--require-build SHA]   # defaults to the terminal redesign

Checks, per clip: gif and png exist and match their recorded SHA-256; every GIF frame decodes, is not blank and
has the manifest size; the recorded command/output carry no local path, user, key or old product name; and the
text each frame actually shows (read back cell by cell with the recorder's own font; not the hero
browser film) carries none of those either; and the
`build` stamp written by site/record.py names a commit descended from the required build. The default
accepts both histories of the terminal redesign and the exact records imported in the public squash. Exit 1 on any finding.
"""
from __future__ import annotations
import functools, hashlib, json, re, subprocess, sys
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
def capture_manifest(repo: Path, commit: str) -> dict:
    result = subprocess.run(['git', '-C', str(repo), 'show', commit + ':site/captures.json'], capture_output=True)
    return json.loads(result.stdout) if result.returncode == 0 else {}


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


def frame_findings(path: Path, size) -> list[str]:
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
            m = LEAKS.search(frame_text(rgb))
            if m:
                out.append(f'frame {n} shows {m[0]!r}')
        if n == 0:
            out.append('no frames')
    return out


def audit(captures: dict, require_build: str = REDESIGN, folder=folder_of, repo: Path = ROOT) -> dict[str, list[str]]:
    findings: dict[str, list[str]] = {}
    for key, row in captures.items():
        f = []
        d = folder(key)
        for ext in ('gif', 'png'):
            p = d / f'{key}.{ext}'
            if not p.is_file():
                f.append(f'{p.name} missing')
            elif hashlib.sha256(p.read_bytes()).hexdigest() != row.get(ext):
                f.append(f'{p.name} does not match its recorded SHA-256 (edited after recording)')
        if (d / f'{key}.gif').is_file() and row.get('size'):
            f += frame_findings(d / f'{key}.gif', row['size'])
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
        if f:
            findings[key] = f
    return findings


def main():
    args = sys.argv[1:]
    req = args[args.index('--require-build') + 1] if '--require-build' in args else REDESIGN
    captures = json.loads((SITE / 'captures.json').read_text())
    found = audit(captures, req)
    for k, fs in sorted(found.items()):
        for x in fs:
            print(f'{k}: {x}')
    print(f'Audited {len(captures)} clips: {len(captures) - len(found)} clean, {len(found)} with findings')
    sys.exit(1 if found else 0)


if __name__ == '__main__':
    main()
