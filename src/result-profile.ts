const MASK = '********';
const NONE: readonly string[] = Object.freeze([]);

export function platformResults(env: NodeJS.ProcessEnv = process.env): boolean {
  const value = env.MINIPERF_RESULT_PROFILE;
  if (!value) return false;
  if (value === 'platform') return true;
  throw new Error('MINIPERF_RESULT_PROFILE must be platform or unset');
}

function forms(value: string): string[] {
  const f3 = encodeURIComponent(value).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
  const f5 = f3.replaceAll('%20', '+');
  return [...new Set([value, encodeURIComponent(value), f3, f3.replaceAll('%2F', '/'), f5, f5.replaceAll('~', '%7E'),
    new URLSearchParams([['', value]]).toString().slice(1)])];
}

export function redactValues(env: NodeJS.ProcessEnv = process.env): readonly string[] {
  const names = env.MINIPERF_REDACT_ENV;
  if (!names) return NONE;
  const out = new Set<string>();
  for (const raw of names.split(',')) {
    const value = env[raw.trim()];
    if (raw.trim() && value) for (const form of forms(value)) out.add(form);
  }
  return out.size ? [...out].sort((a, b) => b.length - a.length) : NONE;
}

export function redact(text: string, values: readonly string[] = redactValues()): string {
  for (const value of values) text = text.split(value).join(MASK);
  return text;
}

/** Python source: defines mask(text) with the rules of redact(). Embedded by the generated Apiritif and Selenium scripts. */
export const pythonMask = `import os
from urllib.parse import quote, quote_plus

def _secret_forms(value):
    plus = quote_plus(value)
    return {value, quote(value, safe="!'()*"), quote(value, safe=""), quote(value), plus,
            plus.replace("~", "%7E"), quote_plus(value, safe="*").replace("~", "%7E")}

_secret_names = [name.strip() for name in os.environ.get("MINIPERF_REDACT_ENV", "").split(",")]
_secret_values = sorted({form for name in _secret_names if name for form in _secret_forms(os.environ.get(name, "")) if form}, key=len, reverse=True)

def mask(text):
    for value in _secret_values:
        text = text.replace(value, "********")
    return text
`;
