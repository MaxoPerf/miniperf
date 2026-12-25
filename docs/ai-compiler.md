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

## Lines that wait

A line that begins with "Wait for ..." or "Wait until ..." is an order to wait, not a claim to prove. It ends with the wait that the sentence
names (appears, is visible, is gone, is enabled, a text, an address), also when that state is reached already, and also when the element is not on
the page now and the sentence says how to find it. A state that never comes while compiling fails the line with its own words. A line that
checks ("verify", "should", "is") still needs a step that proves its claim.
