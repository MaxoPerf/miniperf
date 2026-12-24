// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Contrast of the Catppuccin token pairs the site actually uses (WCAG 2.x). Text needs 4.5, UI parts 3.
const css = readFileSync(new URL('../site/assets/catppuccin.css', import.meta.url), 'utf8');
const token = Object.fromEntries([...css.matchAll(/--([a-z0-9-]+):(#[0-9a-f]{6})/g)].map(m => [m[1], m[2]]));
const lum = hex => {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(v => v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

const text = [
  ['ctp-text', ['ctp-base', 'ctp-mantle', 'ctp-crust', 'ctp-surface0']],
  ['ctp-subtext1', ['ctp-base', 'ctp-mantle', 'ctp-crust']],
  ['ctp-subtext0', ['ctp-base', 'ctp-mantle', 'ctp-crust', 'ctp-surface0']],
  ['ctp-overlay2', ['ctp-mantle', 'ctp-crust']],      // code comments, language label
  ['ctp-overlay1', ['ctp-crust']],                    // line numbers
  ['ctp-mauve', ['ctp-base', 'ctp-mantle', 'ctp-crust', 'ctp-surface0']], // accent text, keywords
  ['ctp-lavender', ['ctp-base', 'ctp-mantle', 'ctp-crust']],
  ['ctp-blue', ['ctp-base', 'ctp-mantle', 'ctp-crust', 'ctp-surface0']],  // links, names
  ['ctp-green', ['ctp-mantle', 'ctp-crust']],
  ['ctp-peach', ['ctp-mantle', 'ctp-crust', 'ctp-surface0']],             // numbers, inline code
  ['ctp-sky', ['ctp-mantle', 'ctp-crust']],
  ['ctp-flamingo', ['ctp-mantle', 'ctp-crust']],
  ['ctp-teal', ['ctp-mantle', 'ctp-crust']],
  ['ctp-red', ['ctp-mantle', 'ctp-crust']],
  ['ctp-yellow', ['ctp-mantle', 'ctp-crust']],
  ['ctp-crust', ['ctp-mauve', 'ctp-lavender']],       // button label on the accent
  ['ctp-base', ['ctp-mauve']],
  ['lat-text', ['lat-base', 'lat-mantle', 'lat-crust']],  // light demo shop
  ['lat-subtext1', ['lat-base', 'lat-mantle']],
];
for (const [fg, bgs] of text) for (const bg of bgs) {
  test(`${fg} on ${bg} reads as text`, () => assert.ok(ratio(token[fg], token[bg]) >= 4.5, `${fg}/${bg} = ${ratio(token[fg], token[bg]).toFixed(2)}`));
}
test('white on the shop button', () => assert.ok(ratio('#ffffff', token['lat-blue']) >= 4.5));
test('focus ring and borders stay visible', () => {
  for (const bg of ['ctp-base', 'ctp-mantle', 'ctp-crust']) assert.ok(ratio(token['ctp-mauve'], token[bg]) >= 3);
  assert.ok(ratio(token['ctp-surface2'], token['ctp-base']) >= 1.5);
});
