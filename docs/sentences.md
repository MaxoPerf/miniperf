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
- `Set the start time to 18:30 and the end time to 21:00`
- `Set the setup window from 10 March 2027 to 11 March 2027`

A day without a year takes the year that the page shows. A full date is the safest. The lock keeps the date that compile typed. `One day later` or `tomorrow` names no date, so write the date itself. `Same day, but at 16:00` works when the page shows the day.

## Files and dragging

- `Upload floorplan.txt as the floor plan`
- `Change my photo to avatar.png`
- `Move "Coffee break" to the top of the running order`

Name the file as it lies in your project folder, with its ending. A name with spaces needs quotes, as in `Upload "my photo.png"`. Compile and run need `--trust-tools`, because the page gets the file. The AI gets only its name.

## Dialogs and frames

- `Cancel the booking and confirm`
- `Delete my account for good`
- `Try to clear the board but say no when it asks`
- `Pay with card 4242424242424242 and code 123`

Some pages ask you to type a word such as DELETE before they delete something. MiniPerf types it when the sentence says "confirm", or when it deletes something "for good" or "permanently".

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

A short message may be gone before the AI looks. MiniPerf remembers what the last action showed, so such a message can be checked too. Every run looks for the same words again and fails when the message denies them, as in "You are not on the list".

`Publish and expect an error` takes the alert that the page shows after the action. The lock keeps its text.

When no fixed check can prove a sentence, compile says so and AI checks it on every run.

## HTTP requests

In a scenario with `executor: http` a sentence can ask your API. See [HTTP sentences](../site/guides/compilation.md#http-sentences).

- `Check that the API is healthy`
- `List only the kitchen products`
- `Delete order 9`
- `Add the note "Leave at the door" to order 7`
- `Check that the response header x-api-version is 2`
- `Sign in as tester@example.com with ${secret.PASSWORD}, then get my profile`

The AI sees only the name of a secret. MiniPerf puts the value into the password field of the request. It is sent once, to a sign-in address of your `baseURL` or of an address that the sentence names. Later sentences can use the token of the answer, as in `Create an order for product 1 using the token`.

AI checks a line about headers on every run. It sees common headers and those that the line names, never cookies, tokens or keys.

## Unclear sentences

When two things fit, MiniPerf asks you on a terminal. Without one the step fails and lists the choices.

| Sentence | The question is about |
| --- | --- |
| `Add the mug to the cart` | which mug |
| `Delete John` | John Carter or John Miller |
| `Add a bag` | a cabin bag or a checked bag |
| `Sort by price` | low to high or high to low |

A failed step looks like this. The AI writes the question, so its words vary.

```text
shop.yaml:8 "Add the mug to the cart" can mean Stoneware Mug or Enamel Mug. Say which one. Answer of the AI: Which mug?
```

Write the answer into the sentence, such as `Add the Stoneware Mug to the cart`.

## What cannot be done

`Add the coffee grinder to the cart` fails when the shop has no grinder. The message gives the reason and often says what to write instead.

`Run the shop journey with 50 users` is not a step. Put users and duration in the [`execution` block](journey-syntax.md#execution-keys). Write a speed limit as a [failure criterion](failure-criteria.md).

Other limits:

- A drawing on a canvas has no elements that a sentence can name.
- A sentence cannot repeat an HTTP request until the answer changes.
- One line cannot send a request and let AI judge the answer. Write two lines.
