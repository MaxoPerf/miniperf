export const MASK = '********';
const NONE: readonly string[] = Object.freeze([]);

export function platformResults(env: NodeJS.ProcessEnv = process.env): boolean {
  const value = env.MINIPERF_RESULT_PROFILE;
  if (!value) return false;
  if (value === 'platform') return true;
  throw new Error('MINIPERF_RESULT_PROFILE must be platform or unset');
}

const hex = (code: number, width: number) => code.toString(16).padStart(width, '0').replace(/[a-f]/g, digit => `[${digit}${digit.toUpperCase()}]`);
const literal = (text: string) => text.replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&');
const XML: Record<string, string> = {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;'};

// Text can be escaped again and again: a JSON answer inside a JSON line inside a quoted log field, and that inside XML or an
// address. Each round doubles the backslashes before a character (and adds one), so four rounds end with 15.
// Backslashes that are percent-encoded themselves are found after up to two rounds.
const SLASH = '(?:%5[cC]|&#92;|&#[xX]5[cC];)', ESCAPES = `(?:\\\\{1,15}|${SLASH}{1,4})`;

/** One character of a secret, or a run of backslashes, as a tool may write it. Every character varies on its own, because tools escape different sets of them. */
function spellings(char: string, bytes: boolean): string[] {
  const code = char.codePointAt(0)!, units = (code > 0xffff ? char : char[0]!).split('');
  const unicode = units.map(unit => ESCAPES + 'u' + hex(unit.charCodeAt(0), 4)).join('');
  const entities = [`&#0{0,4}${code};`, `&#[xX]0{0,4}${hex(code, 1)};`];
  if (char[0] === '\\') {
    // The whole run at once: backslash by backslash, a run of them could be read in too many ways.
    const run = char.length;
    return [...[unicode, ...entities].map(one => `(?:${one}){${run}}`), ...[16, 8, 4, 2, 1].map(times => `\\\\{${times * run}}`),
      ...[4, 2, 1].map(times => `${SLASH}{${times * run}}`)];
  }
  const raw = Buffer.from(char, 'utf8'), json = JSON.stringify(char).slice(1, -1);
  const whole = [[...raw].map(byte => '%' + hex(byte, 2)).join(''), ...(XML[char] ? [XML[char]!] : []), ...entities, literal(bytes ? raw.toString('latin1') : char)];
  return [...('"\'/'.includes(char) ? whole.map(one => `${ESCAPES}?${one}`) : whole), unicode, ...(char === ' ' ? ['\\+'] : []),
    ...(json[0] === '\\' && char !== '"' ? [ESCAPES + json.slice(1)] : [])];
}

/** The characters of a secret, with each run of backslashes as one. */
const parts = (value: string) => value.match(/\\+|[^\\]/gu) ?? [];

const plain = (char: string) => /[a-z0-9]/i.test(char);
// A Windows writer turns each line feed into a carriage return and a line feed.
const one = (char: string, bytes: boolean): string => plain(char) ? char
  : (char === '\n' ? one('\r', bytes) + '?' : '') + '(?:' + spellings(char, bytes).join('|') + ')';

/** Adds to `ends` every place where one spelling of a character that starts at `at` can end, the preferred one first. */
type Step = (text: string, at: number, ends: number[]) => void;
function step(char: string, bytes: boolean): Step {
  const own = bytes ? Buffer.from(char, 'utf8').toString('latin1') : char;
  const patterns = plain(char) ? [] : spellings(char, bytes).map(source => new RegExp(source, 'y'));
  const written: Step = (text, at, ends) => {
    // Every other spelling starts with one of these.
    if (!patterns.length || !'%\\&+\r'.includes(text[at]!)) { if (text.startsWith(own, at)) ends.push(at + own.length); return; }
    for (const pattern of patterns) { pattern.lastIndex = at; if (pattern.test(text)) ends.push(pattern.lastIndex); }
  };
  if (char !== '\n') return written;
  const carriageReturn = step('\r', bytes);
  return (text, at, ends) => {
    const starts: number[] = [];
    carriageReturn(text, at, starts);
    for (const start of [...starts, at]) written(text, start, ends);
  };
}

/** Where the secret that starts at `at` ends, or -1. Keeps every possible end, as one pattern of the whole value would by backtracking. */
function endOf(steps: readonly Step[], text: string, at: number): number {
  let ends = [at];
  for (const next of steps) {
    const found: number[] = [];
    for (const end of ends) next(text, end, found);
    if (!found.length) return -1;
    ends = found.length > 1 ? [...new Set(found)] : found;
  }
  return ends[0]!;
}

// The regex engine cannot compile one pattern of a large value. So one pattern finds where a secret may start,
// by its first characters, and a longer secret is then followed one character at a time.
const HEAD = 32;

/** The first parts of a value. A run of backslashes and the escapes after it can share the text in several ways, so more than two runs could take the regex engine forever. */
function headOf(value: string): string[] {
  const head = parts([...value].slice(0, HEAD).join(''));
  let runs = 0;
  const end = head.findIndex(part => part[0] === '\\' && ++runs > 2);
  return end < 0 ? head : head.slice(0, end);
}

interface Secrets { key: string; search: RegExp; long: (readonly Step[])[] | undefined }
const cached: Partial<Record<'text' | 'bytes', Secrets>> = {};
/** `bytes`: for text that holds one character per byte. */
function secrets(values: readonly string[], bytes: boolean): Secrets {
  const kind = bytes ? 'bytes' : 'text', key = JSON.stringify(values);
  let known = cached[kind];
  if (known?.key === key) return known;
  const heads = values.map(headOf), split = values.map(parts), steps = new Map<string, Step>();
  const stepOf = (char: string) => steps.get(char) ?? steps.set(char, step(char, bytes)).get(char)!;
  return cached[kind] = {
    key,
    search: new RegExp(heads.map(head => head.map(char => one(char, bytes)).join('')).join('|'), 'g'),
    long: values.some((value, index) => heads[index]!.join('') !== value) ? split.map(chars => chars.map(stepOf)) : undefined,
  };
}

// An error of the regex engine holds the whole pattern, which holds the secret. So it goes no further.
const failed = () => new Error('Could not mask secret values');

/** Where every secret is in the text, in every spelling, as [start, end] pairs from left to right. */
export function* secretMatches(text: string, values: readonly string[], bytes = false): Generator<[number, number]> {
  try {
    const { search, long } = secrets(values, bytes);
    for (let from = 0;;) {
      search.lastIndex = from;
      const hit = search.exec(text);
      if (!hit) return;
      let end = long ? -1 : hit.index + hit[0].length;
      // The values are longest first, so the longest secret at this place wins.
      for (const steps of long ?? []) if ((end = endOf(steps, text, hit.index)) >= 0) break;
      if (end >= 0) yield [hit.index, end];
      from = end >= 0 ? end : hit.index + 1;
    }
  } catch { throw failed(); }
}

/** The text with every secret replaced by MASK. The same string when it holds none. */
export function maskSecrets(text: string, values: readonly string[], bytes = false): string {
  try {
    const { search, long } = secrets(values, bytes);
    if (!long) return text.replace(search, MASK);
  } catch { throw failed(); }
  let out = '', copied = 0;
  for (const [start, end] of secretMatches(text, values, bytes)) { out += text.slice(copied, start) + MASK; copied = end; }
  return copied ? out + text.slice(copied) : text;
}

/** The values of the variables named in MINIPERF_REDACT_ENV, longest first. */
export function redactValues(env: NodeJS.ProcessEnv = process.env): readonly string[] {
  const names = env.MINIPERF_REDACT_ENV;
  if (!names) return NONE;
  const out = new Set(names.split(',').map(name => name.trim() && env[name.trim()]).filter((value): value is string => !!value));
  return out.size ? [...out].sort((a, b) => b.length - a.length) : NONE;
}

export function redact(text: string, values: readonly string[] = redactValues()): string {
  return values.length ? maskSecrets(text, values) : text;
}

/** redact() for content that may be binary: every other byte stays as it is. */
export function redactBytes(content: Buffer, values: readonly string[] = redactValues()): Buffer {
  if (!values.length) return content;
  const text = content.toString('latin1'), safe = maskSecrets(text, values, true);
  return safe === text ? content : Buffer.from(safe, 'latin1');
}

/** Python source: defines mask(text) with the rules of redact(). Embedded by the generated Apiritif and Selenium scripts. */
export const pythonMask = String.raw`import json
import os
import re

def _secret_hex(code, width):
    return re.sub("[a-f]", lambda digit: "[" + digit[0] + digit[0].upper() + "]", format(code, "0%dx" % width))

_secret_slash = "(?:%5[cC]|&#92;|&#[xX]5[cC];)"
_secret_escapes = r"(?:\\{1,15}|" + _secret_slash + "{1,4})"

def _secret_spellings(char):
    units = char.encode("utf-16-be") if char[0] != "\\" else b"\x00\\"
    uni = "".join(_secret_escapes + "u" + _secret_hex(units[at] * 256 + units[at + 1], 4) for at in range(0, len(units), 2))
    code = ord(char[0])
    entities = ["&#0{0,4}%d;" % code, "&#[xX]0{0,4}" + _secret_hex(code, 1) + ";"]
    if char[0] == "\\":
        run = len(char)
        return (["(?:%s){%d}" % (one, run) for one in [uni] + entities] +
                [r"\\{%d}" % (times * run) for times in (16, 8, 4, 2, 1)] +
                [_secret_slash + "{%d}" % (times * run) for times in (4, 2, 1)])
    escaped = json.dumps(char, ensure_ascii=False)[1:-1]
    whole = ["".join("%" + _secret_hex(byte, 2) for byte in char.encode("utf-8"))]
    whole += {"&": ["&amp;"], "<": ["&lt;"], ">": ["&gt;"], '"': ["&quot;"], "'": ["&apos;"]}.get(char, []) + entities + [re.escape(char)]
    if char in "\"'/":
        whole = [_secret_escapes + "?" + one for one in whole]
    return whole + [uni] + ([r"\+"] if char == " " else []) + ([_secret_escapes + escaped[1:]] if escaped[0] == "\\" and char != '"' else [])

def _secret_parts(value):
    return re.findall(r"\\+|[^\\]", value)

def _secret_plain(char):
    return re.match("[a-zA-Z0-9]", char) is not None

def _secret_char(char):
    if _secret_plain(char):
        return char
    return (_secret_char("\r") + "?" if char == "\n" else "") + "(?:" + "|".join(_secret_spellings(char)) + ")"

def _secret_head(value):
    head, runs = [], 0
    for part in _secret_parts(value[:32]):
        runs += part[0] == "\\"
        if runs > 2:
            break
        head.append(part)
    return head

def _secret_step(char):
    patterns = [] if _secret_plain(char) else [re.compile(source) for source in _secret_spellings(char)]
    def written(text, at, ends):
        if not patterns or text[at:at + 1] not in "%\\&+\r":
            if text.startswith(char, at):
                ends.append(at + len(char))
            return
        for pattern in patterns:
            found = pattern.match(text, at)
            if found:
                ends.append(found.end())
    if char != "\n":
        return written
    carriage_return = _secret_step("\r")
    def line_feed(text, at, ends):
        starts = []
        carriage_return(text, at, starts)
        for start in starts + [at]:
            written(text, start, ends)
    return line_feed

def _secret_end(steps, text, at):
    ends = [at]
    for step in steps:
        found = []
        for end in ends:
            step(text, end, found)
        if not found:
            return -1
        ends = list(dict.fromkeys(found)) if len(found) > 1 else found
    return ends[0]

_secret_names = [name.strip() for name in os.environ.get("MINIPERF_REDACT_ENV", "").split(",")]
_secret_values = sorted({os.environ[name] for name in _secret_names if name and os.environ.get(name)}, key=len, reverse=True)
_secret_search = re.compile("|".join("".join(map(_secret_char, _secret_head(value))) for value in _secret_values))
_secret_long = None
if any("".join(_secret_head(value)) != value for value in _secret_values):
    _secret_cache = {char: _secret_step(char) for value in _secret_values for char in set(_secret_parts(value))}
    _secret_long = [[_secret_cache[char] for char in _secret_parts(value)] for value in _secret_values]

def mask(text):
    if not _secret_values:
        return text
    if _secret_long is None:
        return _secret_search.sub("********", text)
    out, copied, at = [], 0, 0
    while True:
        hit = _secret_search.search(text, at)
        if not hit:
            break
        for steps in _secret_long:
            end = _secret_end(steps, text, hit.start())
            if end >= 0:
                break
        if end >= 0:
            out += [text[copied:hit.start()], "********"]
            copied = at = end
        else:
            at = hit.start() + 1
    return "".join(out) + text[copied:]
`;
