#!/usr/bin/env python3
"""Record the hero clip (site/assets/tours/hero.gif, .png, .mp4, .webm) from the built CLI.

Part 1: `miniperf run examples/starter/hero/checkout-ramp.yaml` in the live terminal UI while 25 users start over 20 s and the local checkout starts failing.
The local target (examples/starter/hero/checkout-server.mjs) runs in the environment, not in the typed command.
Part 2: `miniperf run examples/starter/hero/checkout-ai.yaml` with one --break per guidance line, and the runtime provider read from AI_PROVIDER, AI_MODEL and AI_ENDPOINT shell variables. Chrome runs headed
on the private display CLIP_DISPLAY (1280x800). Each frame composes a grab of that display (the page only, tab strip and address bar cropped),
the guidance panel with the line being executed highlighted (taken from the run's own pause before each step) and the top of the terminal UI.
The visual check calls a hosted vision model (HERO_KEY_FILE) or the loopback fixture in site/record-inference.mjs. Terminal text, panel text and window titles are checked with the leak
pattern; text inside the browser pixels is not OCR-scanned (no OCR tool here), so look at the frames in hero-frames/ before committing.

    CLIP_DISPLAY=:120 python3 site/record_hero.py

Needs the same tools as site/record.py plus Xvfb (already running on CLIP_DISPLAY) and ffmpeg. Ports 8794 and HERO_STUB_PORT (41417) must be free; HERO_SESSION names the tmux session. The checkout steps run against the live demo store.
"""
from __future__ import annotations
import json, os, re, subprocess, sys, textwrap, time
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont, ImageGrab

sys.path.insert(0, str(Path(__file__).resolve().parent))
import record as R  # noqa: E402

R.SESSION = os.environ.get('HERO_SESSION', 'mphero')
DISPLAY = os.environ['CLIP_DISPLAY']
STUB_PORT = os.environ.get('HERO_STUB_PORT', '41417')
CHECKOUT_PORT = 8794
W, H = 1280, 720
STYLE = R.Style(12, 22, 19.9, 40, 8, W, H)   # 100 columns by 32 rows fill the frame
ENDPOINT = f'http://127.0.0.1:{STUB_PORT}/v1'
CMD1 = 'miniperf run examples/starter/hero/checkout-ramp.yaml'
BREAKS = ('1', '2', '3.1', '4', '5.1', '6')   # one pause before every guidance line (3 and 5 hold several actions)
# With HERO_KEY_FILE (a shell env file) and HERO_KEY_NAME a hosted vision model answers the photo check; without, the loopback stand-in does.
KEY = (os.environ['HERO_KEY_FILE'], os.environ['HERO_KEY_NAME']) if os.environ.get('HERO_KEY_FILE') else None
MODEL = os.environ.get('HERO_MODEL', 'openai/gpt-4o')
AI_ENV = ({'AI_PROVIDER': 'byo', 'AI_MODEL': MODEL, 'AI_ENDPOINT': 'https://openrouter.ai/api/v1'} if KEY
          else {'AI_PROVIDER': 'local', 'AI_MODEL': 'lake', 'AI_ENDPOINT': ENDPOINT})
# The typed command names variables, so frames carry no vendor name or key.
CMD2 = ('miniperf run examples/starter/hero/checkout-ai.yaml --frozen --runtime-provider "$AI_PROVIDER" --runtime-model "$AI_MODEL" '
        '--runtime-endpoint "$AI_ENDPOINT" ' + ('--runtime-api-key-env LIVE_KEY ' if KEY else '') + ' '.join(f'--break {b}' for b in BREAKS))
ANSWERED = (f'answered by a hosted vision model ({MODEL} through OpenRouter)' if KEY
            else 'answered by a local scripted stand-in provider, not a hosted model')
ROWS_SHOWN = 11   # terminal rows inside the composed frame (the run prints its results path further down)
PAGE_AREA = (10, 97, 1280, 800)   # the page below Chrome's tab strip and address bar on the 1280x800 display
LAYOUT = dict(browser=(16, 16, 800, 443), panel=(832, 16, 432, 443), term_y=472, term_h=228)
PF, PB = ImageFont.truetype(R.FONT, 16), ImageFont.truetype(R.BOLD, 16)
HL = (249, 226, 175)   # the highlighted guidance line (Catppuccin yellow)


def guidance_lines():
    """The project's guidance lines in order, one per journey step (the host is dropped from go)."""
    out = []
    for raw in (R.ROOT / 'examples/starter/hero/checkout-ai.yaml').read_text().splitlines():
        m = re.match(r'\s+- (go|ai|storeText): ?(.*)$', raw) or re.match(r'\s+instruction: (.*)$', raw)
        if not m:
            continue
        if m.re.groups == 1:   # instruction line replaces its bare "ai:" entry
            out[-1] = ('ai', m[1])
        elif m[1] == 'go':
            out.append(('go', re.sub(r'^https?://[^/]+', '', m[2])))
        elif m[1] == 'ai' and m[2]:
            out.append(('ai', m[2]))
        elif m[1] == 'ai':
            out.append(('ai', ''))
        else:
            out.append(('save', 'the order id'))
    return out


def browser_grab():
    """The page area of the headed Chrome on the private display (address bar and tabs cropped), or None while no window shows."""
    im = ImageGrab.grab(xdisplay=DISPLAY).convert('RGB')
    if im.getextrema() == ((0, 0), (0, 0), (0, 0)):
        return None
    return im.crop(PAGE_AREA)


def window_titles():
    out = subprocess.run(['xwininfo', '-display', DISPLAY, '-root', '-tree'], capture_output=True, text=True).stdout
    return ' | '.join(re.findall(r'"([^"]+)"', out))


def compose(term_img, lines, step, shot, final):
    """One 1280x720 frame: browser, guidance panel, terminal header and charts."""
    im = Image.new('RGB', (W, H), R.BG)
    d = ImageDraw.Draw(im)
    x, y, w, h = LAYOUT['browser']
    d.rectangle([x - 2, y - 2, x + w + 1, y + h + 1], outline=(88, 91, 112), width=2)
    if shot is None:
        d.text((x + 24, y + 24), 'browser starting' if not final else 'browser closed', font=PF, fill=R.FG)
    else:
        im.paste(shot.resize((w, h), Image.Resampling.LANCZOS), (x, y))
    x, y, w, h = LAYOUT['panel']
    d.rectangle([x, y, x + w, y + h], fill=(24, 24, 37), outline=(88, 91, 112), width=2)
    d.text((x + 16, y + 12), 'Guidance, line by line', font=PB, fill=(137, 180, 250))
    cur = None if final else step - 1   # step is 1-based; 0 before the first pause
    for n, (kind, text) in enumerate(lines):
        ty = y + 48 + n * 64
        on = n == cur
        if on:
            d.rectangle([x + 6, ty - 6, x + w - 6, ty + 57], fill=(49, 50, 68), outline=HL, width=2)
        mark = '>' if on else ('v' if n < step - 1 or final else ' ')
        d.text((x + 16, ty), f'{mark} {n + 1}. {kind}', font=PB, fill=HL if on else (166, 173, 200))
        for k, row in enumerate(textwrap.wrap(text, 38)[:2]):
            d.text((x + 48, ty + 20 + k * 18), row, font=PF, fill=HL if on else R.FG)
    im.paste(term_img.crop((0, 0, W, LAYOUT['term_h'])), (0, LAYOUT['term_y']))
    return im


def film(name, lab, cmd, rows=32, limit=120):
    """Type cmd and film the terminal until the run ends. Returns (frames, final plain text)."""
    term = R.Term(lab, 100, rows)
    frames = []
    try:
        term.type(cmd)
        a, _ = term.grab()
        frames.append((R.render(a, STYLE, rows), 1.6))
        term.keys('Enter')
        term.wait_text('VUs', 30)
        last, t0 = None, time.time()
        while True:
            a, p = term.grab()
            txt = '\n'.join(p)
            R.check_clean(name, txt)
            now = time.time()
            if last is not None:
                frames[-1] = (frames[-1][0], now - last)
            last = now
            frames.append((R.render(a, STYLE, rows), 1.0))
            if 'COMPLETED' in txt or 'FAILED' in txt:
                frames[-1] = (frames[-1][0], 3.5)
                term.keys('q')
                return frames, txt
            if now - t0 > limit:
                raise TimeoutError(name + ': run did not finish')
            time.sleep(0.8)
    finally:
        term.close()


def film2(name, lab, cmd, limit=150):
    """Part 2: the run pauses before every guidance line (--break), so the highlighted line is exactly the one the run executes next
    and then runs after c. Each frame composes the display grab, the guidance panel and the terminal. Returns (frames, text, window titles)."""
    lines = guidance_lines()
    term = R.Term(lab, 100, 32)
    frames, titles, step, last, t0 = [], set(), 0, None, time.time()

    def add(a, shot, seconds, final=False):
        frames.append((compose(R.render(a, STYLE, 32), lines, step, shot, final), seconds))

    try:
        term.type(cmd)
        a, _ = term.grab()
        add(a, None, 2.0)
        term.keys('Enter')
        term.wait_text('PAUSED', 30)
        while True:
            a, p = term.grab()
            txt = '\n'.join(p)
            seen = '\n'.join(p[:ROWS_SHOWN])      # only these rows are in the composed frame
            R.check_clean(name, seen)
            shot = browser_grab()
            titles.add(window_titles())
            end = 'COMPLETED' in txt or 'FAILED' in txt
            paused = re.findall(r'PAUSED\s+before step (\d+)', txt)
            prompt = [row for row in p if 'break >' in row]
            if not end and paused and prompt and prompt[-1].rstrip().endswith('break >') and int(paused[-1]) > step:
                step = int(paused[-1])
                add(a, shot, 1.8)                      # the line about to run, the page as it is
                term.keys('c')
                term.keys('Enter')
                continue
            add(a, shot, 0.5, end)
            if end:
                frames[-1] = (frames[-1][0], 3.5)
                if step != len(lines):
                    raise RuntimeError(f'{name}: highlighted {step} of {len(lines)} guidance lines:\n{txt}')
                # The whole terminal, so the clip ends on the finished run and its results path.
                time.sleep(1)
                a, p = term.grab()
                txt = '\n'.join(p)
                R.check_clean(name, txt)
                frames.append((R.render(a, STYLE, 32), 4.0))
                term.keys('q')
                return frames, txt, titles
            if time.time() - t0 > limit:
                raise TimeoutError(name + ': run did not finish')
            time.sleep(0.15)
    finally:
        term.close()


def main():
    for var in ('MAXOPERF_API_KEY', 'MAXOPERF_ACCOUNT_ID', 'MAXOPERF_API_URL'):
        os.environ.pop(var, None)
    R.free_port_check([CHECKOUT_PORT, int(STUB_PORT)])
    os.environ['PORT'] = STUB_PORT
    R.WORK.mkdir(parents=True, exist_ok=True)
    lab = R.Lab('hero1', servers=[['node', 'examples/starter/hero/checkout-server.mjs']])   # the target runs in the environment
    try:
        frames, t1 = film('hero1', lab, CMD1, limit=80)
    finally:
        lab.close()
    poster = frames[-1][0]
    lab = R.Lab('hero2', servers=[] if KEY else [['node', str(R.SITE / 'record-inference.mjs')]], env={'MINIPERF_FROZEN': '1', **AI_ENV}, secret=KEY)
    try:
        f2, t2, titles = film2('hero2', lab, CMD2)
    finally:
        lab.close()
    frames += f2
    texts = [t1, t2]
    R.check_clean('hero2 panel', '\n'.join(text for _, text in guidance_lines()))
    for title in titles:
        R.check_clean('hero2 window title', title)
    # ---- save
    out = R.TOURS
    imgs = [f for f, _ in frames]
    pal = [i.quantize(256, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE) for i in imgs]
    gif = out / 'hero.gif'
    pal[0].save(gif, save_all=True, append_images=pal[1:], duration=[int(s * 1000) for _, s in frames], loop=0, optimize=True, disposal=1)
    poster.save(out / 'hero.png', optimize=True)
    fdir = R.WORK / 'hero-frames'
    fdir.mkdir(exist_ok=True)
    lines = []
    for n, (im, s) in enumerate(frames):
        im.save(fdir / f'{n:03d}.png')
        lines += [f"file '{fdir}/{n:03d}.png'", f'duration {s:.3f}']
    lines.append(f"file '{fdir}/{len(frames) - 1:03d}.png'")
    (fdir / 'list.txt').write_text('\n'.join(lines) + '\n')
    for ext, codec in (('mp4', ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '24', '-movflags', '+faststart']), ('webm', ['-c:v', 'libvpx-vp9', '-crf', '34', '-b:v', '0', '-pix_fmt', 'yuv420p'])):
        subprocess.run(['ffmpeg', '-loglevel', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', str(fdir / 'list.txt'), '-vf', 'fps=15', *codec, str(out / f'hero.{ext}')], check=True)
    caps = json.loads(R.CAPTURES.read_text())
    caps['hero'] = dict(
        caption='Checkout load test with errors appearing as users ramp up, then an AI-guided checkout with the real browser window and the guidance line being executed highlighted; the photo check is ' + ANSWERED + '.',
        command=CMD1 + '\n' + CMD2, view='dashboard', exit=0, output='\n\n'.join(texts), size=[W, H],
        gif=R.sha(gif), png=R.sha(out / 'hero.png'), build=R.BUILD)
    R.CAPTURES.write_text(json.dumps(caps, indent=2, ensure_ascii=False, sort_keys=True) + '\n')
    print('frames', len(frames), 'dir', fdir)


if __name__ == '__main__':
    main()
