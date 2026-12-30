# Sentences you can write

Write a step the way you would ask a person. These examples come from our test requests on small demo sites. Use the names your own page shows.

An AI provider compiles each sentence once. Set one with `miniperf ai use`. Review the actions in the lock file, because another page or model can read a sentence differently. See [how AI reads your page and acts](../site/guides/compilation.md#how-ai-reads-your-page-and-acts).

## A complete file

Each plain line under `steps` is a sentence. Save this as `shop.yaml` and change the address.

<!-- file: shop.yaml -->
```yaml
version: 1
baseURL: http://127.0.0.1:3000
scenarios:
  shop:
    browser: chrome
    steps:
      - go: /category/kitchen
      - Add the cheapest mug to the cart
      - Check that the Stoneware Mug costs €12.00
reporting:
  - module: passfail
    criteria:
      - fail > 0%
```

```sh
miniperf run shop.yaml
```

On a terminal MiniPerf asks before it opens a browser and tells you what it sends. Without a terminal, compile first with `miniperf compile shop.yaml --allow-generated` and review the lock file.

## Open a page

- `Open the Travel Mug page`
- `Open the Sessions page`
- `Open the volunteer handbook and confirm that I have read it`

## Click

- `Click "Forgot your password?"`
- `Click "Send a new code"`
- `Reject all cookies`
- `Add the cheapest mug to the cart`
- `Delete the user Priya Nair`

## Fill in

- `Enter "Dana Whitlock" as the full name`
- `Type "Harbour Readers" into the organisation field`
- `Write "Doors open at six" in the welcome message`
- `Change the quantity to 4`
- `Clear the announcement and publish`

`Change the quantity to 4` asks for a result. When the field has its own button that applies the value, such as Update in a cart, MiniPerf presses it, too. `Enter 4 in the Quantity field` only fills in the field.

For a password write `${secret.NAME}`, as in `Sign in as mira with ${secret.PASSWORD}`. MiniPerf refuses a password written in the sentence. On a terminal it asks for the value once and can save it. In a script, put `PASSWORD` in the environment and add `--secret PASSWORD`. See [local secrets](../site/guides/secrets.md#store-local-secrets).

## Choose

- `Choose Workshop as the event type`
- `Select the Banquet seating layout`
- `Tick "Coffee service"`
- `Select Vegan and Gluten free in dietary needs`
- `Turn off "Send me reminders"`
- `Choose seats 13C and 13D`

## Dates and times

- `Search for a flight to Vienna on 1 April`
- `Set the delivery date to 5 March 2027`
- `Set the start time to 18:30 and the end time to 9 pm`
- `Set the setup window from 10 March 2027 to 11 March 2027`

A day without a year takes the year that the page shows. A full date is the safest. The lock keeps the date that compile typed. `3/4/2027` can mean March or April, so MiniPerf asks. `One day later` or `tomorrow` names no date, so write the date itself. `Same day, but at 16:00` works when the page shows the day.

## Files and dragging

- `Upload floorplan.txt as the floor plan`
- `Change my photo to avatar.png`
- `Move "Coffee break" to the top of the running order`

Name the file as it lies in your project folder, with its ending. A name with spaces needs quotes, as in `Upload "my photo.png"`. Compile and run need `--trust-tools`, because the page gets the file. The AI gets only its name.

## Scrolling, windows and the page as a whole

- `Scroll to the bottom of the page`, `Scroll down 2 pages`, `Scroll up 500 pixels`, `Scroll the order table to the end`
- `Go back`, `Go forward`, `Refresh the page`, `Take a screenshot`
- `Open a new window with https://help.example.com`, `Switch to the second window`, `Close the window`, `Resize the window to 1280 by 720`, `Maximize the window`
- `Double-click the file`, `Right-click the row`, `Press and hold the Record button`, `Move the pointer away from the menu`, `Submit the form`
- `Remember the order number as ORDER`, `Remember the page title as TITLE`, `Print the order number`, `Reset the variables ORDER and TITLE`
- `Check that the page title is Acme Shop`, `Check that the page does not contain "Out of stock"`, `Check that the address contains /checkout`, `Check that there are 3 items in the list`, `Check that the user agent contains Edg`, `Make sure the browser is Firefox` (Edge is `Edg/`, Chrome is `Chrome/` without `Edg/`, Firefox is `Firefox/`)

A sentence with one reading is turned into a step without the AI. When the step is a script (scroll, back, refresh, a count, a check of the address), MiniPerf writes it from a fixed template and puts only the words of your sentence into it, as quoted text. Such a script needs no review, and a run does not need `--trust-tools` for it. A check that names a variable, such as `Check that the address contains ${SLUG}`, reads the variable when it runs: the value is never written into the script. Say `${secret.NAME}` or a data column in a variable first. A script that the AI or you wrote needs both.

Windows are numbered from 1. A click that opens a window or another site is recorded as it is; the next line starts on the page that the browser shows then, so write `Switch to the second window` when the next line belongs to the new window.

## Dialogs and frames

- `Cancel the booking and confirm`
- `Try to clear the board but say no when it asks`
- `Pay with card 4242424242424242 and code 123`

A sentence that uses a stored secret as a reference, such as `Type the password using the secret ${secret.LOGIN_PASSWORD}`, compiles. A password, token or key that you write out never goes to the AI and is refused. An address with a query or a fragment, such as `Go to https://shop.example.com/search?q=shoes`, compiles; one that carries a token is refused. An address without a scheme, such as `shop.example.com/login`, means https. A line that starts with `Use` calls a flow only when a flow of that name is given: `Use ORDER as the discount code` is a sentence.

A sentence can answer a question that the browser itself asks. It can also fill a form inside a frame when the frame comes from the same site.

## Several actions

One sentence may ask for several actions. All of them must be done, or the step fails.

- `Add a note Eggs and then delete the Milk note`
- `Choose size L and colour black, then add it to the cart`
- `Add the Teapot, open the cart and apply code SAVE10`
- `Search for Zoe and delete her`
- `Sign in as mira with ${secret.PASSWORD} and keep me signed in`

## Checks

- `Check that the discount is €1.20`
- `Check that there are 25 users`
- `Check that order 1001 is Paid`
- `Check that seat 12C is available`
- `Check that the "Send request" button is disabled`
- `Verify the candle is sold out`
- `Subscribe with kai@example.com and check that it says "You are on the list"`

`Check that the page says we host 120 guests` also finds "We host 120 guests": without quotes, the first letter may be a capital on the page. Quoted words must match exactly.

A short message may be gone before the AI looks. MiniPerf remembers what the last action showed, so such a message can be checked too. Every run looks for the same words again and fails when the message denies them, as in "You are not on the list".

You do not need to know the words. `Subscribe with kai@example.com and check that a thank you message appears` takes the message that the page shows, and the lock keeps its text. This works for a thank you, a success message or a confirmation, when the sentence claims nothing else about it. MiniPerf does not take a message that says that something failed, was refused or is still going on.

`Publish and expect an error` takes the alert that the page shows after the action. The lock keeps its text.

`Ensure the page is scrolled to the bottom` checks where the window is. `to the top` and `down` work the same way.

When no fixed check can prove a sentence, compile says so and AI checks it on every run.

## HTTP requests

In a scenario with `executor: http` a sentence can ask your API. See [HTTP sentences](../site/guides/compilation.md#http-sentences).

- `Check that the API is healthy`
- `List only the kitchen products`
- `Delete order 9`
- `Add the note "Leave at the door" to order 7`
- `Check that the response header x-api-version is 2`
- `Check that deleting order 9 answers with no content`
- `Sign in as tester@example.com with ${secret.PASSWORD}, then get my profile`

The words of your API may be in another language than the sentence. `Check that order 7 is shipped` also fits an answer with `"status": "versendet"`.

The AI sees only the name of a secret. MiniPerf puts the value into the password field of the request. It is sent once, to a sign-in address of your `baseURL` or of an address that the sentence names. Later sentences can use the token of the answer, as in `Create an order for product 1 using the token`.

To prove that a request with an idempotency key has one effect, ask for it twice. MiniPerf sends the same request two times and checks the status that your API description names for a repeat, such as `200` after `201`. A line that proves this without the word `twice` has to be exactly one of these two forms, with the key or the word `send`: `verify payments are idempotent: order 7, key k-77, two identical calls` or `Send two identical calls with the idempotency key k-77 for order 7`. With any other word in it, such as `not`, `dry run` or `the docs say`, MiniPerf sends no call for it. Here is the whole test:

```yaml
baseURL: http://127.0.0.1:3000
execution:
  - {executor: http, scenario: shop}
scenarios:
  shop:
    steps:
      - ai: Pay order 7 twice with the same idempotency key k-77 and check there is only one payment
```

A line can wait for a job. When it says to wait, poll or keep checking, or `until it is done`, the run reads the state again every second until every check of the line holds, at most 25 times. `Valid until 2027` is no wait, and neither is `do not wait` or `the poll is closed`. An answer 502, 503 or 504 is read again within the same 25 reads. A load run starts no further read after the end of its `hold-for`. Then it fails and says what it waited for, such as `$.status was still not "done" after 25 requests`. The read and its check have to come from the same line. Here is the whole test:

```yaml
baseURL: http://127.0.0.1:3000
execution:
  - {executor: http, scenario: shop}
scenarios:
  shop:
    steps:
      - ai: Start a sales report and wait until it is done
```

Exports to other tools, such as k6 or JMeter, do not wait: there the state is read once.

AI checks a line about headers on every run. It sees common headers and those that the line names, never cookies, tokens or keys.

## Unclear sentences

When two things fit, MiniPerf asks you on a terminal. Without one the step fails and lists the choices.

| Sentence | The question is about |
| --- | --- |
| `Add the mug to the cart` | which mug |
| `Delete John` | John Carter or John Miller |
| `Add a bag` | a cabin bag or a checked bag |
| `Sort by price` | low to high or high to low |
| `Set the date to 3/4/2027` | 3 April or 4 March |

A failed step looks like this. The AI writes the question, so its words vary.

```text
shop.yaml:8 "Add the mug to the cart" can mean Stoneware Mug or Enamel Mug. Say which one. Answer of the AI: Which mug?
```

When the AI picks one of several controls with the same name and the sentence does not say which, MiniPerf asks it once more before it uses that control.

Write the answer into the sentence, such as `Add the Stoneware Mug to the cart`.

## Conditions of If

An `If` line asks one question about the page, and the lines under it run when the answer is yes. A question with one clear reading becomes a fixed rule at compile time, without a model, and the test then checks it again on every run:

```yaml
- |
    Go to https://shop.example/cart
    If the Accept all cookies button is visible:
      Click Accept all cookies
    Otherwise:
      Click Checkout
```

The rule can look at:

- an element, by role and name: visible, present (also hidden), enabled or checked, and the negation of each (`the Pay now button is disabled`);
- the text of an element or of the whole page (`the page contains "Out of stock"`);
- what a field holds (`the Email field holds ada@example.com`);
- the address or the title (`the URL contains /checkout`, `the title starts with Shop`);
- how many elements of a kind there are (`there are more than 3 links`);
- a variable compared with a text or a number, written as an expression (`If ${total} > 5:`). A variable in plain words ("the total is more than 5") has no fixed reading and fails with the message above.

Wording, spelling, negation and the language of the question do not matter when the meaning is clear. The compiler reads the page that the test is on, so a name must be a control the page shows, or one that a line under the `If` writes. The lines under the `If` compile even when the question is false now, as long as the page shows what they name.

When no fixed rule can say what you mean, the line fails and says so, unless the test may decide at run time. Then write what to look at, for example `the page contains "text"`, `the URL contains /path`, or `the Pay now button is enabled`.

## What cannot be done

`Add the coffee grinder to the cart` fails when the shop has no grinder. The message gives the reason and often says what to write instead.

`Run the shop journey with 50 users` is not a step. Put users and duration in the [`execution` block](journey-syntax.md#execution-keys). Write a speed limit as a [failure criterion](failure-criteria.md).

Other limits:

- `Repeat until ...`, `While ...`, `Keep clicking ... until ...` and `For each row in a file` are not supported; the message names the construct. Write a number of times (`Repeat 3 times:`, at most 20) or wait for the state with one line, such as `Wait until the cart is empty`.

- A drawing on a canvas has no elements that a sentence can name.
- A sentence repeats an HTTP request only to wait for one field to hold a value, as described under [HTTP requests](#http-requests).
- One line cannot send a request and let AI judge the answer. Write two lines.

## Frames, waits, picked elements and guidance

- **Frames.** "Switch to the payment-frame frame" (by name), "Switch to frame 0" (by index), "Switch to the chat support frame" (by the words of the frame) and "Switch back to the page" compile to a `switchFrame` step.
- **Waits.** "Wait for ..." and "Wait until ..." order a wait and claim nothing: the line ends with the wait the sentence names, also when the state is reached already.
- **A state that is named.** "Confirm Carter is not suspended, his status must be Active" compiles to one fixed check of `Active`. The denied states need no check of their own when they are states of the same kind (such as active, suspended and invited) and the line says `his status must be` or `it must be`, and the run asks no AI. A line such as `the door is not locked, it must be Closed` keeps both claims. Here is the whole test:

  ```yaml
  scenarios:
    users:
      browser: {name: chrome}
      steps:
        - go: https://shop.example/users
        - ai: Confirm Carter is not suspended, his status must be Active
  ```
- **A name that stands in a field.** "Remove Tom from the co-hosts" finds the row whose input holds Tom. Values of fields are never sent to the AI. MiniPerf compares them on your machine, and when a field holds a text that your sentence itself names, the AI learns only that this field holds that text. It never does so for a password field, a field masked like one, a field whose name, label or caption speaks of a password, PIN, key, security code or IBAN, or a secret. The row is then saved by that value, also when it is the only one (when the field may be secret, is a text area or holds more than 60 characters, the line is refused instead; beside a password field the button keeps its own name), so a run follows Tom when the list changes its order, and fails when Tom is gone. For a field that holds `Tom Reyes`, the line names only `Tom`, so a run also takes another Tom when he is the only one left. Write the full name to rule that out. A field that holds `Reyes, Tom` is not found by `Tom`. A field that is itself the target keeps its own selector, and a field that the run typed into names no row. When only a script holds the value, no selector can find it again and the line does not compile. Here is the whole test:

  ```yaml
  scenarios:
    event:
      browser: {name: chrome}
      steps:
        - go: https://events.example/new
        - ai: Remove Tom from the co-hosts
  ```
- **A picked element.** When a user picks the element of a line, every action on an element uses it, not only "Click".
- **Values in guidance.** A value or an address written in the guidance of a line counts like one written in the line, with the same checks for secrets.
- **Run-to-run changes.** When a sentence says that its target or value changes from run to run, the line comes back with `runtimeHint: {instruction, why}`. It never makes the line a Runtime AI line.
- **State, not credential.** "cookies is shown", "the banner is hidden" tell a state. "password is hunter2" stays a credential and is refused.
- **Cookies in plain words.** "Print the cookies with scriptEval" names an action, not a value, and is allowed. A value, a header or `name=value` behind "cookies" is refused.
- **Standing directives.** A directive that does not fit a line is no open part of it: when the answer lists it as left over, the line still compiles.
