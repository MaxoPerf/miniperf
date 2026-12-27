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

/** One character of a secret as a tool may write it. Every character varies on its own, because tools escape different sets of them. */
function spellings(char: string, bytes: boolean): string {
  if (/[a-z0-9]/i.test(char)) return char;
  const raw = Buffer.from(char, 'utf8'), code = char.codePointAt(0)!;
  // A Windows writer turns each line feed into a carriage return and a line feed.
  return (char === '\n' ? spellings('\r', bytes) + '?' : '') + '(?:' + [...new Set([
    [...raw].map(byte => '%' + hex(byte, 2)).join(''),
    char.split('').map(unit => '\\\\u' + hex(unit.charCodeAt(0), 4)).join(''),
    ...(XML[char] ? [XML[char]!] : []), `&#0{0,4}${code};`, `&#[xX]0{0,4}${hex(code, 1)};`, ...(char === ' ' ? ['\\+'] : []), ...(char === '/' ? ['\\\\\\/'] : []),
    literal(JSON.stringify(char).slice(1, -1)).replace(/[^\x00-\x7f]+/g, () => bytes ? raw.toString('latin1') : char),
    literal(bytes ? raw.toString('latin1') : char)])].join('|') + ')';
}

const cached: Partial<Record<'text' | 'bytes', {key: string; pattern: RegExp}>> = {};
/** Finds every secret in every spelling. `bytes`: for text that holds one character per byte. */
export function secretPattern(values: readonly string[], bytes = false): RegExp {
  const kind = bytes ? 'bytes' : 'text', key = JSON.stringify(values);
  let known = cached[kind];
  if (known?.key !== key) known = cached[kind] = {key, pattern: new RegExp(values.map(value => [...value].map(char => spellings(char, bytes)).join('')).join('|'), 'g')};
  return known.pattern;
}

/** The values of the variables named in MINIPERF_REDACT_ENV, longest first. */
export function redactValues(env: NodeJS.ProcessEnv = process.env): readonly string[] {
  const names = env.MINIPERF_REDACT_ENV;
  if (!names) return NONE;
  const out = new Set(names.split(',').map(name => name.trim() && env[name.trim()]).filter((value): value is string => !!value));
  return out.size ? [...out].sort((a, b) => b.length - a.length) : NONE;
}

export function redact(text: string, values: readonly string[] = redactValues()): string {
  return values.length ? text.replace(secretPattern(values), MASK) : text;
}

/** redact() for content that may be binary: every other byte stays as it is. */
export function redactBytes(content: Buffer, values: readonly string[] = redactValues()): Buffer {
  if (!values.length) return content;
  const text = content.toString('latin1'), safe = text.replace(secretPattern(values, true), MASK);
  return safe === text ? content : Buffer.from(safe, 'latin1');
}

/** Python source: defines mask(text) with the rules of redact(). Embedded by the generated Apiritif and Selenium scripts. */
export const pythonMask = String.raw`import json
import os
import re

def _secret_hex(code, width):
    return re.sub("[a-f]", lambda digit: "[" + digit[0] + digit[0].upper() + "]", format(code, "0%dx" % width))

def _secret_char(char):
    if re.match("[a-zA-Z0-9]", char):
        return char
    units = char.encode("utf-16-be")
    found = ["".join("%" + _secret_hex(byte, 2) for byte in char.encode("utf-8")),
             "".join(r"\\u" + _secret_hex(units[at] * 256 + units[at + 1], 4) for at in range(0, len(units), 2))]
    found += {"&": ["&amp;"], "<": ["&lt;"], ">": ["&gt;"], '"': ["&quot;"], "'": ["&apos;"], " ": [r"\+"], "/": [r"\\/"]}.get(char, [])
    found += ["&#0{0,4}%d;" % ord(char), "&#[xX]0{0,4}" + _secret_hex(ord(char), 1) + ";"]
    return (_secret_char("\r") + "?" if char == "\n" else "") + "(?:" + "|".join(found + [re.escape(json.dumps(char, ensure_ascii=False)[1:-1]), re.escape(char)]) + ")"

_secret_names = [name.strip() for name in os.environ.get("MINIPERF_REDACT_ENV", "").split(",")]
_secret_values = sorted({os.environ[name] for name in _secret_names if name and os.environ.get(name)}, key=len, reverse=True)
_secret_pattern = re.compile("|".join("".join(map(_secret_char, value)) for value in _secret_values))

def mask(text):
    return _secret_pattern.sub("********", text) if _secret_values else text
`;
