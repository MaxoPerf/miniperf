#!/usr/bin/env python3
"""Re-record the terminal clips under site/assets from the built CLI (dist/cli.js).

Each manifest entry's command runs in a real bash inside tmux (fixed size, deterministic
environment). Frames come from `tmux capture-pane -e`, are rendered with Pillow and the
output, exit code and SHA-256 digests are written back to site/captures.json.

    python3 site/record.py [key ...]          # default: every key in captures.json
    python3 site/record.py --list             # keys and which recipe records them
    python3 site/record.py --out DIR [--rows FILE] key ...   # trial: media and captures.json go to DIR

A row with "view": "dashboard" types its command lines in a 100 by 24 terminal and records the
live dashboard until the finished screen; "interaction" names the keys pressed on the way and
"expect" lists text the output must hold.

Needs: tmux, Python 3.11+, Pillow, DejaVu Sans Mono, Node 22. One capture at a time.
"""
from __future__ import annotations
import hashlib, json, os, re, shlex, shutil, signal, socket, subprocess, sys, time
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

SITE = Path(__file__).resolve().parent
ROOT = SITE.parent
TOURS = SITE / 'assets' / 'tours'
CAPTURES = SITE / 'captures.json'
# A run prints the folder of its results, so the scratch copies need a path that names no user. Each clip removes its own.
WORK = Path(os.environ.get('MINIPERF_RECORD_WORK', '/tmp/mp'))
FONT = '/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf'
BOLD = '/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf'
BUILD = subprocess.run(['git', '-C', str(ROOT), 'rev-parse', 'HEAD'], capture_output=True, text=True).stdout.strip()  # commit the clips were recorded from
SESSION = os.environ.get('RECORD_SESSION', 'mprec')
COLS = 120      # what the CLI assumes when its output is piped
# Catppuccin Mocha (https://catppuccin.com/palette); the ANSI slots follow the official terminal mapping.
BG, FG = (30, 30, 46), (205, 214, 244)            # base, text
MANTLE, SURFACE0, OVERLAY1 = (24, 24, 37), (49, 50, 68), (127, 132, 156)
PALETTE = [(69, 71, 90), (243, 139, 168), (166, 227, 161), (249, 226, 175), (137, 180, 250), (245, 194, 231),
           (148, 226, 213), (186, 194, 222), (88, 91, 112), (243, 139, 168), (166, 227, 161), (249, 226, 175),
           (137, 180, 250), (245, 194, 231), (148, 226, 213), (166, 173, 200)]
# Never allowed in an image or in the saved output.
LEAKS = re.compile(re.escape(socket.gethostname()) + r'|/home/|/Users/|/root|/var/tmp|miniperf-record|speedy|maxoperf-bot|' + 'blaze' + 'meter|tau' + 'rus|\\b' + 'bz' + 't\\b|'
                   r'[A-Za-z0-9_-]{24,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{10,}|(?:token|secret|key)=\S{8,}', re.I)


FORWARDED = ('SE_BROWSER_PATH', 'JAVA_HOME', 'LD_LIBRARY_PATH', 'SE_CACHE_PATH', 'PLAYWRIGHT_BROWSERS_PATH', 'NUGET_PACKAGES', 'DOTNET_ROOT',
             'DOTNET_CLI_TELEMETRY_OPTOUT', 'DOTNET_NOLOGO', 'DOTNET_CLI_HOME', 'ERL_ROOT', 'MAVEN_ARGS')


def tool_env():
    """Variables that locate programs prepared outside the repository (see site/record_tools.py)."""
    return {k: v for k, v in os.environ.items() if k.startswith(('MINIPERF_', 'CLIP_')) or k in FORWARDED}


LIMIT = 400_000   # bytes per GIF; the hero clip is recorded by record_hero.py and is exempt
# Exit codes that are the point of a clip; every other command must end 0.
EXIT = {'example-hero-checkout-ramp-yaml': 3, 'example-checkout-run-yml': 3, 'monitor-lag': 3, 'monitor-extension': 3, 'native-verdict': 1}
AGENTS = ('codex', 'claude', 'cursor-agent', 'agy')
# The loopback provider is named, so a terminal run never looks for an agent on this machine.
PROVIDER = {'MINIPERF_AI_PROVIDER': 'local', 'MINIPERF_AI_MODEL': 'fixture', 'MINIPERF_AI_ENDPOINT': 'http://127.0.0.1:41417/v1'}
# What the screen shows once a key of a clip has taken effect, and the still pictures docs/terminal.md links.
KEY_SHOWS = {'terminal-results': {'a': 'Explain /', '?': 'Keyboard help'},
             'terminal-control': {'c': '(enter a number)', 'Enter': 'Confirm this change', 'y': 'applied · revision 1'}}
STILLS = {'terminal-results': {'a': 'terminal-explain', '?': 'terminal-help'},
          'terminal-control': {'Enter': 'terminal-review', 'y': 'terminal-applied'}}
KEY_NAMES = {'Esc': 'Escape', 'Enter': 'Enter', 'Tab': 'Tab', 'Up': 'Up', 'Down': 'Down'}


# ---- helpers ---------------------------------------------------------------------------------
def sh(*cmd, **kw):
    return subprocess.run(cmd, check=kw.pop('check', True), capture_output=True, text=True, **kw)


SOCKET = ['-L', os.environ['RECORD_SOCKET']] if os.environ.get('RECORD_SOCKET') else []


def tmux(*args, **kw):
    return sh('tmux', *SOCKET, *args, **kw)


def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def free_port_check(ports):
    for p in ports:
        s = subprocess.run(['bash', '-c', f'exec 3<>/dev/tcp/127.0.0.1/{p}'], capture_output=True)
        if s.returncode == 0:
            sys.exit(f'Port {p} is already in use; stop the other process first')


class Lab:
    """A fresh working copy per key: tracked examples plus recipe files, a PATH shim and background servers."""

    def __init__(self, key, cwd='.', files=None, servers=(), env=None, setup=(), secret=None):
        self.key = key
        self.secret = secret   # (shell env file, variable name) exported to the terminal as LIVE_KEY
        self.dir = WORK / 'lab'   # one clip at a time; a short path keeps the printed result folder readable
        shutil.rmtree(self.dir, ignore_errors=True)
        self.dir.mkdir(parents=True)
        shutil.copytree(ROOT / 'examples', self.dir / 'examples')
        (self.dir / 'home').mkdir()
        (self.dir / 'xdg').mkdir()
        (self.dir / 'inputrc').write_text('set enable-active-region off\n')   # a pasted command is not shown selected
        (self.dir / 'node_modules').symlink_to(ROOT / 'node_modules')   # fixtures import the MCP SDK
        bin_ = self.dir / '.bin'
        bin_.mkdir()
        shim = bin_ / 'miniperf'
        shim.write_text(f'#!/bin/sh\nexec node {shlex.quote(str(ROOT / "dist/cli.js"))} "$@"\n')
        shim.chmod(0o755)
        for tool in ('node', 'npm', 'npx'):   # not their folder: it can hold agent commands
            (bin_ / tool).symlink_to(shutil.which(tool))
        for alias, target in (('jmx2yaml', 'converters/jmx2yaml.js'),):
            f = bin_ / alias
            f.write_text(f'#!/bin/sh\nexec node {shlex.quote(str(ROOT / "dist" / target))} "$@"\n')
            f.chmod(0o755)
        for name, text in (files or {}).items():
            p = self.dir / name
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text(text() if callable(text) else text)
        self.cwd = self.dir / cwd
        self.servers = []
        self.extra_env = env or {}
        try:
            self._prepare(servers, setup, bin_)
        except BaseException:
            self.close()
            raise

    def _prepare(self, servers, setup, bin_):
        for srv in servers:
            self.start(srv)
        for line in setup:   # unrecorded preparation, run in the same folder with the same PATH
            r = subprocess.run(['bash', '-c', line], cwd=self.cwd, capture_output=True, text=True, env={
                'PATH': f'{os.environ.get("RECORD_EXTRA_PATH", "")}:{bin_}:/usr/local/bin:/usr/bin:/bin', **PROVIDER, **tool_env(), **self.extra_env,
                'HOME': str(self.dir / 'home'), 'XDG_CONFIG_HOME': str(self.dir / 'xdg'), 'MINIPERF_ROOT': str(ROOT)})
            if r.returncode:
                raise RuntimeError(f'setup failed: {line}\n{r.stdout}{r.stderr}')

    def start(self, argv, cwd=None):
        log = open(self.dir / f'.server{len(self.servers)}.log', 'wb')
        p = subprocess.Popen(argv, cwd=cwd or self.dir, stdout=log, stderr=subprocess.STDOUT, start_new_session=True)
        self.servers.append(p)
        time.sleep(1.2)
        if p.poll() is not None:
            raise RuntimeError(f'Fixture server {argv} exited: {(self.dir / ".server0.log").read_text()[:300]}')

    def close(self):
        for p in self.servers:
            p.terminate()
        for p in self.servers:
            try:
                p.wait(5)
            except subprocess.TimeoutExpired:
                p.kill()
        shutil.rmtree(self.dir, ignore_errors=True)


# ---- tmux terminal ---------------------------------------------------------------------------
class Term:
    def __init__(self, lab, cols, rows):
        self.lab, self.cols, self.rows = lab, cols, rows
        self.status = lab.dir / '.status'
        self.status.write_text('')
        env = {
            'PATH': f'{lab.dir}/.bin:/usr/local/bin:/usr/bin:/bin',
            'HOME': str(lab.dir / 'home'), 'XDG_CONFIG_HOME': str(lab.dir / 'xdg'), 'TERM': 'xterm-256color', 'LANG': 'C.UTF-8', 'LC_ALL': 'C.UTF-8',
            'SHELLOPTS': 'pipefail', 'INPUTRC': str(lab.dir / 'inputrc'), 'PS1': r'\[\e[1;32m\]$\[\e[0m\] ', 'PS2': '  ',
            'PROMPT_COMMAND': f'echo $? >> {self.status}', 'HISTFILE': '/dev/null', **PROVIDER, **lab.extra_env,
        }
        # Tools prepared outside the repository (set by the caller): JDK, JMeter, Gatling, k6, Locust.
        env.update(tool_env())
        if os.environ.get('CLIP_DISPLAY'):   # a virtual display for the headed browser
            env['DISPLAY'] = os.environ['CLIP_DISPLAY']
        if os.environ.get('RECORD_EXTRA_PATH'):   # directories of tools prepared outside the repository
            env['PATH'] = f"{os.environ['RECORD_EXTRA_PATH']}:{env['PATH']}"
        if 'MINIPERF_K6_PATH' in env:
            env['PATH'] = f"{os.path.dirname(env['MINIPERF_K6_PATH'])}:{env['PATH']}"
        if 'JAVA_HOME' in env:
            env['PATH'] = f"{env['JAVA_HOME']}/bin:{env['PATH']}"
        found = [a for a in AGENTS if shutil.which(a, path=env['PATH'])]
        if found:
            raise RuntimeError(f'{lab.key}: agent commands on the terminal PATH: {found}')
        tmux('kill-session', '-t', SESSION, check=False)
        envs = ' '.join(f'{k}={shlex.quote(v)}' for k, v in env.items())
        shell = 'bash --norc --noprofile'
        if lab.secret:   # the key is read inside the session from the file, so its value never appears on a command line or in a frame
            path, name = lab.secret
            inner = f'. {shlex.quote(path)}; export LIVE_KEY="${name}"; unset {name}; exec env PS1={shlex.quote(env["PS1"])} {shell}'
            shell += f' -c {shlex.quote(inner)}'
        tmux('new-session', '-d', '-s', SESSION, '-x', str(cols), '-y', str(rows), '-c', str(lab.cwd), f'env -i {envs} {shell}')
        tmux('set-option', '-t', SESSION, 'history-limit', '5000')
        self.wait_prompt(1, 10)

    def done(self):
        return len(self.status.read_text().split())

    def wait_prompt(self, n, timeout):
        end = time.time() + timeout
        while time.time() < end:
            if self.done() >= n:
                return
            time.sleep(0.15)
        raise TimeoutError(f'{self.lab.key}: no prompt after {timeout}s')

    def exit_code(self):
        return int(self.status.read_text().split()[-1])

    def type(self, text):
        subprocess.run(['tmux', *SOCKET, 'load-buffer', '-b', 'rec', '-'], input=text, text=True, check=True)
        tmux('paste-buffer', '-p', '-d', '-b', 'rec', '-t', SESSION)
        time.sleep(0.3)

    def keys(self, *k, literal=False):
        tmux('send-keys', '-t', SESSION, *(['-l'] if literal else []), *k)

    def grab(self, history=False):
        """Return (ansi_lines, plain_lines) without trailing blank rows."""
        # One capture: two could straddle a redraw and give a picture that differs from its text.
        a = tmux('capture-pane', '-p', '-e', '-t', SESSION, *(['-S', '-'] if history else [])).stdout.split('\n')
        p = [SGR.sub('', line).replace('\x0e', '').replace('\x0f', '').rstrip() for line in a]
        while p and not p[-1].strip():
            p.pop(), a.pop()
        return a[:len(p)], p

    def wait_text(self, needle, timeout=40):
        end = time.time() + timeout
        while time.time() < end:
            if needle in '\n'.join(self.grab()[1]):
                return
            time.sleep(0.25)
        raise TimeoutError(f'{self.lab.key}: never saw {needle!r}:\n' + '\n'.join(self.grab()[1]))

    def close(self):
        tmux('kill-session', '-t', SESSION, check=False)


# ---- rendering -------------------------------------------------------------------------------
SGR = re.compile(r'\x1b\[([0-9;:]*)m')


def parse_ansi(line):
    cells, fg, bg, bold, dim, rev = [], None, None, False, False, False
    pos = 0
    for m in SGR.finditer(line):
        for ch in line[pos:m.start()]:
            cells.append((ch, fg, bg, bold, dim, rev))
        pos = m.end()
        codes = [int(c) if c else 0 for c in re.split('[;:]', m[1])] or [0]
        i = 0
        while i < len(codes):
            c = codes[i]
            if c == 0: fg = bg = None; bold = dim = rev = False
            elif c == 1: bold = True
            elif c == 2: dim = True
            elif c == 22: bold = dim = False
            elif c == 7: rev = True
            elif c == 27: rev = False
            elif 30 <= c <= 37: fg = PALETTE[c - 30]
            elif 90 <= c <= 97: fg = PALETTE[c - 90 + 8]
            elif 40 <= c <= 47: bg = PALETTE[c - 40]
            elif 100 <= c <= 107: bg = PALETTE[c - 100 + 8]
            elif c == 39: fg = None
            elif c == 49: bg = None
            elif c in (38, 48):
                if codes[i + 1] == 5:
                    n = codes[i + 2]
                    col = PALETTE[n] if n < 16 else (
                        (lambda v: tuple(55 + 40 * x if x else 0 for x in v))(((n - 16) // 36, ((n - 16) // 6) % 6, (n - 16) % 6))
                        if n < 232 else (8 + 10 * (n - 232),) * 3)
                    i += 2
                else:
                    col = tuple(codes[i + 2:i + 5]); i += 4
                if c == 38: fg = col
                else: bg = col
            i += 1
    for ch in line[pos:]:
        cells.append((ch, fg, bg, bold, dim, rev))
    return [c for c in cells if c[0] not in '\r\x0f']


class Style:
    def __init__(self, cw, ch, size, padx, pady, w, h):
        self.cw, self.ch, self.padx, self.pady, self.w, self.h = cw, ch, padx, pady, w, h
        self.font, self.bold = ImageFont.truetype(FONT, size), ImageFont.truetype(BOLD, size)


STYLE_TEXT = Style(9, 18, 15, 33, 21, 1146, 438)         # 120 columns, at least 22 rows
STYLE_TUI = Style(10, 19, 16.6, 5, 6, 1010, 468)         # 100 columns, 24 rows


def render(ansi_lines, style, rows):
    img = Image.new('RGB', (style.w, max(style.h, rows * style.ch + 2 * style.pady) if style is STYLE_TEXT else style.h), BG)
    d = ImageDraw.Draw(img)
    for r, line in enumerate(ansi_lines[:rows]):
        y = style.pady + r * style.ch
        for c, (ch, fg, bg, bold, dim, rev) in enumerate(parse_ansi(line)):
            f, b = fg or FG, bg
            if rev: f, b = b or BG, fg or FG
            if dim: f = tuple(int(x * .6 + z * .4) for x, z in zip(f, BG))
            x = style.padx + c * style.cw
            if b: d.rectangle([x, y, x + style.cw - 1, y + style.ch - 1], fill=b)
            if '\u2800' <= ch <= '\u28ff':      # braille charts: the font has no glyphs, so draw the dots
                bits = ord(ch) - 0x2800
                for bit, (dx, dy) in enumerate([(0, 0), (0, 1), (0, 2), (1, 0), (1, 1), (1, 2), (0, 3), (1, 3)]):
                    if bits >> bit & 1:
                        px, py = x + dx * style.cw // 2 + 1, y + dy * style.ch // 4 + 1
                        d.rectangle([px, py, px + style.cw // 2 - 2, py + style.ch // 4 - 2], fill=f)
            elif ch != ' ':
                d.text((x, y), ch, font=style.bold if bold else style.font, fill=f)
    return img


def save_clip(key, frames, folder=TOURS, spare=()):
    """frames: [(PIL image, seconds)]. Writes the looping <key>.gif. `spare` numbers the frames taken while
    a run was going; every other one is left out until the file is within LIMIT."""
    spare = list(spare)
    while True:
        gif = write_gif(key, frames, folder)
        if gif.stat().st_size <= LIMIT or key == 'hero':
            return gif
        if not spare:
            raise RuntimeError(f'{key}: {gif.stat().st_size} bytes, over {LIMIT}')
        drop = set(spare[::2])
        frames = [f for i, f in enumerate(frames) if i not in drop]
        spare = [i - sum(d < i for d in drop) for i in spare if i not in drop]


def write_gif(key, frames, folder):
    imgs = [f for f, _ in frames]
    gif = folder / f'{key}.gif'
    pal = [i.quantize(256, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE) for i in imgs]
    pal[0].save(gif, save_all=True, append_images=pal[1:], duration=[int(s * 1000) for _, s in frames], loop=0,
                optimize=True, disposal=1)
    return gif


# ---- recipes ---------------------------------------------------------------------------------
from record_recipes import recipe  # noqa: E402  (fixture table, same folder)


BAD = r'known failures [1-9]|\b[1-9][0-9]* failed, |Done performing with code: [1-9]|^miniperf: |Original run FAILED|ENOENT|Recompile the|Supply --|Check failed|0 passed out of 0|cannot import|ERROR: (?!Failed|Monitor)'


# Lines a clip must show: an exit code alone cannot tell a verdict from a broken setup.
EXPECT = {'example-api-first-run-books-yaml': ('"completed": 1', '"failed": 0'),
          'native-control-export': ('k6 · shop', 'Wrote '),
          'native-control-launch': ('value false', 'skipped then', 'Completed 1 iteration on k6.'),
          'native-verdict': ('6 passed out of 6 decisions', '0 passed out of 6 decisions')}


def check_expected(key, out):
    missing = [t for t in EXPECT.get(key, ()) if t not in out]
    if missing:
        raise RuntimeError(f'{key}: output lacks {missing}:\n{out}')


def check_clean(key, text):
    m = LEAKS.search(text)
    if m:
        raise ValueError(f'{key}: output leaks {m[0]!r}:\n{text}')


def record_text(key, row, rcp, fixed_rows=None):
    lab = Lab(key, **rcp['lab'])
    term = None
    try:
        term = Term(lab, COLS, fixed_rows or 60)
        before = 1
        term.type(row['command'])
        typed_ansi, typed_plain = term.grab()
        typed_rows = len(typed_plain)
        term.keys('Enter')
        mids, start = [], time.time()
        timeout = rcp.get('timeout', 150)
        while term.done() < before + 1:
            if time.time() - start > timeout:
                raise TimeoutError(f'{key}: command still running after {timeout}s')
            time.sleep(0.5)
            if rcp.get('frames', True) and time.time() - start > 1.2:
                a, p = term.grab()
                if p != typed_plain and (not mids or mids[-1][1] != p):
                    mids.append((a, p))
        time.sleep(0.4)
        code = term.exit_code()
        want = EXIT.get(key, 0)
        if code != want:
            raise RuntimeError(f'{key}: exit {code}, expected {want}:\n' + '\n'.join(term.grab(True)[1][typed_rows:]))
        a, p = term.grab(history=not fixed_rows)
        # drop the trailing prompt line
        assert p[-1].strip() == '$', f'{key}: no prompt after the command: {p[-3:]}'
        a, p = a[:-1], p[:-1]
        out = '\n'.join(l.rstrip() for l in p[typed_rows:]).rstrip('\n')
        check_clean(key, out + '\n' + '\n'.join(p[:typed_rows]))
        check_expected(key, out)
        if want == 0 and re.search(BAD, out, re.M):
            raise RuntimeError(f'{key}: the command reported an error even though it exited 0:\n{out}')
        rows = fixed_rows or max(22, len(p) + 1)
        sty = STYLE_TEXT
        if key == 'example-api-first-run-books-yaml':
            # Fit the short local summary to a phone without changing terminal output.
            screens = [typed_plain, p, *(screen for _, screen in mids)]
            rows = max(map(len, screens))
            columns = max(len(line) for screen in screens for line in screen)
            sty = Style(9, 18, 15, 18, 18, columns * 9 + 36, rows * 18 + 36)
        frames = [(render(typed_ansi, sty, rows), 1.8)]
        keep = [m for m in mids if m[1] != p]
        step = max(1, len(keep) // 3)
        for ma, mp in keep[::step][:3]:
            ma, mp = ma[:], mp[:]
            if mp and mp[-1].strip() != '$':
                frames.append((render(ma, sty, rows), 0.8))
        frames.append((render(a, sty, rows), 6.0))
        size = [sty.w, max(sty.h, rows * sty.ch + 2 * sty.pady)]
        for im in frames:
            assert im[0].size == tuple(size)
        return frames, dict(output=out, exit=code, size=size)
    finally:
        if term: term.close()
        lab.close()


def record_dashboard(key, row, rcp):
    """Type each line of the command and record what the dashboard shows while it runs, its finished screen,
    the keys of the row, and the lines it leaves in the terminal. The command is never piped, so the
    dashboard appears."""
    cols, rows, sty = 100, 24, STYLE_TUI
    keys = [k.strip() for k in row.get('interaction', '').split(',') if k.strip()]
    lab = Lab(key, **rcp['lab'])
    term = None
    frames, spare, stills, seen = [], [], {}, []
    consented, compiled, after_answer = False, False, 0

    def add(screen, seconds, running=False):
        ansi, plain = screen
        check_clean(key, '\n'.join(plain))
        if running:
            spare.append(len(frames))
        frames.append((render(ansi, sty, rows), seconds))
        return frames[-1][0]

    def dashboard():
        return tmux('display-message', '-p', '-t', SESSION, '#{alternate_on}').stdout.strip() == '1'

    def press():
        while keys:
            name = keys.pop(0)
            before = term.grab()[1]
            term.keys(KEY_NAMES.get(name, name), literal=name not in KEY_NAMES)
            shows = KEY_SHOWS.get(key, {}).get(name)
            if shows:
                term.wait_text(shows, 20)
            time.sleep(1)
            screen = term.grab()
            if screen[1] != before:
                image = add(screen, 3.5)
                if name in STILLS.get(key, {}):
                    stills[STILLS[key][name]] = image

    try:
        term = Term(lab, cols, rows)
        poster, typed_rows = None, 0
        for number, line in enumerate(re.split(r'(?<!\\)\n', row['command']), 2):
            term.type(line)
            screen = term.grab()
            typed_rows = typed_rows or len(screen[1])
            add(screen, 1.8)
            term.keys('Enter')
            start, last, since, previous = time.time(), 0, None, screen[1]
            while term.done() < number:
                if time.time() - start > rcp.get('timeout', 150):
                    raise TimeoutError(f'{key}: still running after {rcp.get("timeout", 150)}s:\n' + '\n'.join(term.grab()[1]))
                screen = term.grab()
                text = '\n'.join(screen[1])
                if row.get('consent') and not consented and not dashboard() and re.search(r'\[y/N\]\s*$', text.rstrip()):
                    add(screen, 3.0)   # the question as the person reads it, then the answer that the row gives
                    term.keys(row['consent'], literal=True)
                    time.sleep(0.6)
                    add(term.grab(), 1.2)
                    term.keys('Enter')
                    consented, after_answer = True, len(frames)
                if dashboard() and re.search(r'\? +help', text):   # the last thing painted: the frame is whole
                    if 'q exit' in text:   # the finished screen stays until a key is pressed
                        time.sleep(1.2)
                        finished = term.grab()
                        poster = len(frames)
                        add(finished, 6.0)
                        seen.append('\n'.join(finished[1]))
                        press()
                        term.keys('q')
                        term.wait_prompt(number, 30)
                        break
                    since = since or time.time()
                    if screen[1] != previous and time.time() - last >= 0.9:
                        add(screen, 0.7, running=True)
                        last, previous = time.time(), screen[1]
                    if keys and time.time() - since > rcp.get('keys_after', 8):
                        press()
                time.sleep(0.1)
            time.sleep(0.4)
            code = term.exit_code()
            want = EXIT.get(key, 0) if number - 1 == len(re.split(r'(?<!\\)\n', row['command'])) else 0
            if code != want:
                raise RuntimeError(f'{key}: exit {code}, expected {want}:\n' + '\n'.join(term.grab(True)[1][-30:]))
            ansi, plain = term.grab(history=True)
            assert plain[-1].strip() == '$', f'{key}: no prompt after the command: {plain[-3:]}'
            ansi, plain = ansi[:-1], plain[:-1]
            if row.get('consent') and number == 2 and poster is not None and not compiled:
                # The compile ran between the answer and the dashboard, too fast to catch on the screen: its own lines stay in the terminal, before the dashboard's.
                asked = next((i for i, text in enumerate(plain) if '[y/N]' in text), None)
                chosen = next((i for i, text in enumerate(plain) if text.startswith('New actions from AI')), None)
                if asked is not None and chosen is not None and chosen > asked:
                    first = max(0, asked - 3)
                    at = after_answer
                    frames.insert(at, (render(ansi[first:chosen + 2], sty, rows), 5.0))
                    poster += 1
                    spare[:] = [i + 1 if i >= at else i for i in spare]
                    compiled = True
            result = max((i for i, text in enumerate(plain) if text.startswith('── Result')), default=None)
            if result is not None and len(plain) - result > rows:   # the verdict would scroll off: show it first
                add((ansi[result:result + rows], plain[result:result + rows]), 4.0)
            add((ansi[-rows:], plain[-rows:]), 6.0 if poster is not None else 3.0)
        if poster is None:
            raise RuntimeError(f'{key}: no finished dashboard was seen:\n' + '\n'.join(term.grab(True)[1][-30:]))
        if keys:
            raise RuntimeError(f'{key}: keys never pressed: {keys}')
        if row.get('consent') and not consented:
            raise RuntimeError(f'{key}: the question that the row answers was never asked')
        output = '\n'.join(l.rstrip() for l in term.grab(history=True)[1][typed_rows:-1]).strip('\n')
        check_clean(key, output)
        missing = [text for text in row.get('expect', ()) if text not in output]
        if missing:
            raise RuntimeError(f'{key}: output lacks {missing}:\n{output}')
        if code == 0 and re.search(BAD, output, re.M):
            raise RuntimeError(f'{key}: the command reported an error even though it exited 0:\n{output}')
        return frames, dict(output=output, exit=code, size=[sty.w, sty.h], view='dashboard'), dict(
            poster=poster, spare=spare, stills=stills, finished=seen)
    finally:
        if term:
            term.close()
        lab.close()


def record_compile(row):
    """The homepage clip: plan, compile and frozen replay, typed one after another in one real 120 x 26 terminal."""
    from record_recipes import JOURNEY
    rows, frames = 26, []
    lab = Lab('compile', servers=[JOURNEY])
    term = Term(lab, COLS, rows)
    try:
        for n, src in enumerate(row['sequence'], 2):
            term.type(captures_cache[src]['command'])
            a, p = term.grab()
            frames.append((render(a, STYLE_TEXT, rows), 1.8))
            term.keys('Enter')
            term.wait_prompt(n, 120)
            time.sleep(0.4)
            if term.exit_code():
                raise RuntimeError(f'compile: {src} exited {term.exit_code()}')
            a, p = term.grab()
            a, p = a[:-1], p[:-1]
            check_clean('compile', '\n'.join(p))
            if re.search(BAD, '\n'.join(p), re.M):
                raise RuntimeError('compile: unexpected output:\n' + '\n'.join(p))
            frames.append((render(a, STYLE_TEXT, rows), 6.0))
            term.keys('C-l'); time.sleep(0.4)
        return frames, {}
    finally:
        term.close()
        lab.close()


def main():
    global captures_cache
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))   # a time limit still stops the fixture servers
    args = sys.argv[1:]
    captures = captures_cache = json.loads(CAPTURES.read_text())
    out, manifest = None, CAPTURES
    if '--out' in args:
        at = args.index('--out')
        out = Path(args[at + 1]).resolve()
        del args[at:at + 2]
        out.mkdir(parents=True, exist_ok=True)
        manifest = out / 'captures.json'
    if '--rows' in args:
        if not out:
            sys.exit('--rows is for a trial run: add --out DIR')
        at = args.index('--rows')
        for k, v in json.loads(Path(args[at + 1]).read_text()).items():
            captures[k] = {**captures.get(k, {}), **v}
        del args[at:at + 2]
    written = json.loads(manifest.read_text()) if out and manifest.is_file() else {}
    if args == ['--list']:
        for k in captures:
            print(k, 'dashboard' if captures[k].get('view') == 'dashboard' else 'text' if recipe(k, captures[k]) else 'NO RECIPE')
        return
    for var in ('MAXOPERF_API_KEY', 'MAXOPERF_ACCOUNT_ID', 'MAXOPERF_API_URL'):
        os.environ.pop(var, None)
    if not (ROOT / 'dist/cli.js').is_file():
        sys.exit('Run npm run build first')
    free_port_check([8787, 8789, 41417])
    WORK.mkdir(parents=True, exist_ok=True)
    keys = args or [k for k in captures if k == 'compile' or recipe(k, captures[k])]
    failed = []
    for key in keys:
        row = captures[key]
        try:
            print('recording', key, flush=True)
            extra = dict(poster=-1, spare=(), stills={}, finished=[])
            if key == 'compile' and row.get('view') != 'dashboard':
                frames, info = record_compile(row)
            else:
                rcp = recipe(key, row)
                if rcp is None:
                    raise RuntimeError('no recipe: this clip needs a tool or fixture this machine lacks')
                if row.get('view') == 'dashboard':
                    frames, info, extra = record_dashboard(key, row, rcp)
                else:
                    frames, info = record_text(key, row, rcp)
            folder = out or (SITE / 'assets' if key == 'compile' else TOURS)
            folder.mkdir(parents=True, exist_ok=True)
            gif = save_clip(key, frames, folder, extra['spare'])
            frames[extra['poster']][0].save(folder / f'{key}.png', optimize=True)
            for name, img in extra['stills'].items():
                img.save(folder / f'{name}.png', optimize=True)
            row.update(gif=sha(gif), png=sha(folder / f'{key}.png'), build=BUILD, **info)
            if out:
                written[key] = row
                (out / f'{key}.finished.txt').write_text('\n'.join(extra['finished']) + '\n')
            manifest.write_text(json.dumps(written if out else captures, indent=2, ensure_ascii=False, sort_keys=True) + '\n')
        except Exception as e:  # keep going; report at the end
            failed.append((key, str(e).splitlines()[0][:200]))
            print('FAILED', key, e, flush=True)
    if failed:
        print('\nNot recorded:')
        for k, why in failed:
            print(' ', k, '-', why)
        sys.exit(1)


if __name__ == '__main__':
    sys.path.insert(0, str(SITE))
    main()
