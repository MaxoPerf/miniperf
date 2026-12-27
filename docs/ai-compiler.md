# This page moved

Continue to [AI steps](https://miniperf.io/library/ref-intent.html#compiler-scope-and-locks).

## Links that lead to another site

A compile that runs on a page may only visit the origins that the lines name, the origin of the page and the origins that the caller lists.
A sign-in or a payment often lives on another site, so `compileLines` takes the entry `"*"` in `origins`:

```ts
await compileLines({ ...input, origins: ['*'] });
```

With it, a link, a click that opens a new window or tab and a `go` may lead to any address of `http` and `https`, and lines such as
"Switch to the new window" or "Switch to the first window" then work on the page they lead to. Without it the compile stops at the first
address that nothing names, as before.

Secrets keep their own rule: a secret is typed only on a page of an origin that a line or the caller names, never because `"*"` is given.

## Page code that the AI wrote

When no action fits a line, the AI may answer with a short page script. MiniPerf reads the script as code and lets only known-safe parts pass:
reading the page, scrolling, clicking an element, sending an event, and setting the value, checked state, scroll position, `dataset` or a common `style` of an element, with plain text only.
Everything else is refused, such as the network, cookies, storage, navigation, building elements or HTML, any address (`src`, `href`, `action`, `url(...)`),
names built at run time, a method of the page that is not called right away (for example `list.forEach(el.setAttribute, el)` or `const f = el.click`), `Object`, `eval`, timers, a `${...}` reference or anything that looks like a secret. The refusal goes back to the AI in one sentence. What is left comes back with `needsReview: true`.

By default it is not run and `compileLines` ends at that line. Pass `scripts: 'run'` to run it in the page like any other step and go on with the next lines:

```ts
await compileLines({ ...input, scripts: 'run' });
```

On a page that answers by messages, such as a browser extension, a script is never run: its line is returned and the lines after it are compiled on the page as it is.

The line still says `needsReview: true`, so you can show the code to the person who owns the test.

## Values that the line does not write

A line such as "fill in the city" fails, because it names no value: the AI never invents one. Write the value, or ask for made-up ones with
"test values", "sample data" or similar words: "fill in the shipping address with test values". The AI then types short plain values, which the
lock and the saved step hold as text. A card is `DEMO-1234`, its expiry `12/30` and its code `000`. A field for a password, a code or a key is never filled this way, whether its type, label, hint or purpose says so: name a secret for it. The values need a look at the page, so a compile without a page asks for one.

## Guidance that corrects a line

Guidance of a line with the word "instead" ("click the first add to cart button instead") takes the place of the line. Other guidance only says more about it.

## Lines that wait

A line that begins with "Wait for ..." or "Wait until ..." is an order to wait, not a claim to prove. It ends with the wait that the sentence
names (appears, is visible, is gone, is enabled, a text, an address), also when that state is reached already, and also when the element is not on
the page now and the sentence says how to find it. A state that never comes while compiling fails the line with its own words. A line that
checks ("verify", "should", "is") still needs a step that proves its claim.
