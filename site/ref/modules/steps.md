# Journey steps

Steps are the actions of a `version: 1` journey. Each entry under `scenarios.<name>.steps` holds exactly one action.

Write a step with its own key, such as `request:`, `assert:` or `shared` actions like `push:`. The key selects the part. `request:` is `miniperf:request`, and `resetVariables:` is `miniperf:reset-variables`. A browser step is any browser action, such as `go:` or `click:`. No step is the default.

`miniperf plugin list --built-in` prints the built-in parts as `miniperf:NAME`. A journey does not write that name. `- plugin: miniperf:request` stops with a message that points to the short form. A step from your own plugin is written `- plugin: id:name` with an optional `with` mapping. See [engine plugins](../../guides/engine-plugins.md).

Grouping keys such as `transaction`, `if`, `repeat` and `for-each` belong to the engine and are not parts. See [control flow](ref-journey.html#control-flow-and-conditions).

## Check names in a form or a browser

`checkNames` from `@maxoperf/miniperf/steps/check` reads the text of a project and returns its unknown top keys and the unknown fields of its steps, each with `line`, `column`, `severity`, `code` and `message`, with the same hint as `miniperf check`. It needs no Node module, so it runs in a browser. It checks names only: a text with no problem here can still be refused by `miniperf check`. Flow files that the text calls are not read.

```js
import {checkNames} from '@maxoperf/miniperf/steps/check';

checkNames('scenarios:\n  main:\n    steps:\n      - reqest: https://demo.maxoperf.com\n');
// [{line: 4, column: 9, severity: 'error', code: 'unknown_key', message: 'Unknown key reqest. Did you mean request? …'}]
```

## All steps

Generated from `@maxoperf/miniperf/steps` by `node scripts/schema-fields.mjs --write`. Do not edit. Editors draw their menus and forms from the same list.

### Navigation

| Step | Key | Runs in | Fields |
| --- | --- | --- | --- |
| Go to URL | `go` | browser | `url` URL |
| Open window | `openWindow` | browser | `target` Target |
| Switch window | `switchWindow` | browser | `target` Target |
| Close window | `closeWindow` | browser | `target` Target |
| Switch frame | `switchFrame` | browser | `target` Target |
| Maximize window | `maximizeWindow` | browser | none |
| Resize window | `resizeWindow` | browser | `width` Width, `height` Height |
| Go back | `back` | browser | none |
| Go forward | `forward` | browser | none |
| Reload page | `reload` | browser | none |

### Interaction

| Step | Key | Runs in | Fields |
| --- | --- | --- | --- |
| Click | `click` | browser | `locators` Find by |
| Double click | `doubleClick` | browser | `locators` Find by |
| Context click | `contextClick` | browser | `locators` Find by |
| Mouse down | `mouseDown` | browser | `locators` Find by |
| Mouse up | `mouseUp` | browser | `locators` Find by |
| Mouse over | `hover` | browser | `locators` Find by |
| Mouse out | `mouseOut` | browser | `locators` Find by |
| Submit | `submit` | browser | `locators` Find by |
| Type | `type` | browser | `locators` Find by, `value` Text |
| Type secret | `typeSecret` | browser | `locators` Find by, `value` Text |
| Send keys | `press` | browser | `locators` Find by, `key` Key |
| Select option | `select` | browser | `locators` Find by, `option` Option |
| Edit content | `editContent` | browser | `locators` Find by, `value` Text |
| Drag and drop | `drag` | browser | `source` Source locators, `target` Target locators, `sourcePosition` Start point, `sourcePosition.x` X, `sourcePosition.y` Y, `targetPosition` End point, `targetPosition.x` X, `targetPosition.y` Y, `points` Points of the path |
| Check a box | `check` | browser | `locators` Find by |
| Uncheck a box | `uncheck` | browser | `locators` Find by |
| Scroll | `scroll` | browser | `locators` Find by |
| Upload a file | `upload` | browser | `locators` Field, `file` File, `files` Several files, `chooser` Click to open the file picker |
| Download a file | `download` | browser | `locators` Find by, `file` File name |
| Answer a dialog | `dialog` | browser | `mode` Answer, `prompt` Text of the answer |

### Wait

| Step | Key | Runs in | Fields |
| --- | --- | --- | --- |
| Wait for | `wait` | browser | `locators` Find by, `condition` Wait condition, `timeout` Timeout, `message` Message on the page |
| Pause | `pauseFor` | browser | `duration` Duration |

### Assertions

| Step | Key | Runs in | Fields |
| --- | --- | --- | --- |
| Assert text | `assertText` | browser | `locators` Find by, `expected` Expected |
| Assert value | `assertValue` | browser | `locators` Find by, `expected` Expected |
| Assert title | `assertTitle` | browser | `expected` Expected |
| Assert JavaScript | `assertEval` | browser | `expression` Expression, `vars` Variables of the script, `vars.read` Reads, `vars.write` Sets, `vars.reset` Resets |
| Assert page contains | `assertPageContains` | browser | `text` Text, `match` Match, `ignoreCase` Ignore case, `negate` Page must NOT contain it |
| Assert condition | `assert` | browser, http | `assert` Condition |

### Store

| Step | Key | Runs in | Fields |
| --- | --- | --- | --- |
| Remember cookie | `storeCookie` | browser | `cookie` Cookie name, `required` Must be found |
| Set cookie | `setCookie` | browser | `cookie` Cookie name, `value` Value, `url` URL |
| Remember attribute | `storeAttribute` | browser | `locators` Find by, `attribute` Attribute, `required` Must be found |
| Remember URL | `storeUrl` | browser | `queryParam` Query parameter, `required` Must be found |
| Remember storage | `storeStorage` | browser | `area` Storage, `key` Key, `required` Must be found |
| Reset variables | `resetVariables` | browser, http | `resetVariables` Reset |
| Remember text | `storeText` | browser | `locators` Find by, `required` Must be found |
| Remember value | `storeValue` | browser | `locators` Find by, `required` Must be found |
| Remember title | `storeTitle` | browser | none |
| Store string | `storeString` | browser | `value` Value |
| Store JavaScript | `storeEval` | browser | `expression` Expression, `vars` Variables of the script, `vars.read` Reads, `vars.write` Sets, `vars.reset` Resets |
| Read | `read` | browser | `locators` Find by, `attribute` Attribute, `required` Must be found |

### Output

| Step | Key | Runs in | Fields |
| --- | --- | --- | --- |
| Clear cookies | `clearCookies` | browser | none |
| Screenshot | `screenshot` | browser | `name` Name, `fullPage` Full page |
| Run JavaScript | `scriptEval` | browser | `code` JavaScript, `vars` Variables of the script, `vars.read` Reads, `vars.write` Sets, `vars.reset` Resets |
| Echo string | `echoString` | browser | `text` Text |

### Control flow

| Step | Key | Runs in | Fields |
| --- | --- | --- | --- |
| Transaction | `transaction` | browser, http | `transaction` Name |
| If / Else | `if` | browser, http | `if` Condition |
| Loop | `repeat` | browser, http | `counter` Counter, `counter.name` Variable, `counter.start` Start, `counter.step` Step, `repeat` Times, `index` Name of the position, `until` Stop when AI answers yes, `timeout` Timeout, `interval` Wait between tries, `refresh` Ask again with, `refresh.url` URL, `refresh.method` Method |
| For each element | `for-each` | browser, http | `for-each` Repeat over, `for-each.elements` Find by, `for-each.file` Data file, `for-each.from` From row, `for-each.to` To row, `as` Variable, `index` Name of the position |
| Use a flow | `use` | browser, http | `use` Flow, `with` Inputs, `save` Results |
| Call a function | `call` | browser, http | written as YAML |
| Plugin step | `plugin` | browser, http | written as YAML |
| Publish a value | `publish` | browser, http | written as YAML |
| Wait for a value | `await` | browser, http | written as YAML |
| Add to a counter | `increment` | browser, http | written as YAML |
| Add to a queue | `push` | browser, http | written as YAML |
| Take from a queue | `pop` | browser, http | written as YAML |
| Wait for other users | `barrier` | browser, http | written as YAML |

### Requests

| Step | Key | Runs in | Fields |
| --- | --- | --- | --- |
| Send a request | `request` | browser, http | `method` Method, `url` URL, `label` Label, `params` Query parameters, `auth` Authentication, `auth.bearer` Token, `auth.username` User, `auth.password` Password, `headers` Headers, `sign` Signature, `sign.secret` Secret, `sign.header` Header, `json` JSON, `form` Form, `multipart` Files, `multipart.name` Name, `multipart.value` Content, `multipart.value.filename` File name, `multipart.value.content` Content, `multipart.value.type` Type, `multipart.value.encoding` Encoding, `body` Text, `extract` Extract, `extract.name` Remember as, `extract.from` From, `extract.from.jsonpath` JSON path, `extract.from.default` Default, `extract.from.regex` Pattern, `extract.from.header` From header, `extract.from.cookie` From cookie, `assert` Status, body and header, `assert.check` Check, `assert.check.status` Status, `assert.check.contains` Body contains, `assert.check.matches` Body matches, `assert.check.subject` Part of the response, `assert.check.contains` Header, `assert-jsonpath` JSON path, `assert-jsonpath.jsonpath` JSON path, `assert-jsonpath.expected-value` Expected, `timeout` Time limit, `thinkTime` Wait after the request, `followRedirects` Follow redirects, `cookies` Keep cookies, `cookieTransfer` Share cookies with the browser, `retry` Retry, `retry.attempts` Tries, `retry.delayMs` Wait between tries (ms), `retry.statuses` Retry on status |
| WebSocket | `websocket` | browser, http | written as YAML |
| Call over gRPC | `grpc` | browser, http | written as YAML |

### AI

| Step | Key | Runs in | Fields |
| --- | --- | --- | --- |
| While | `while` | browser, http | `while` Question for AI, `maxAttempts` Most tries, `timeout` Timeout, `interval` Wait between tries, `refresh` Ask again with, `refresh.url` URL, `refresh.method` Method |
| Switch | `switch` | browser, http | `switch` Question for AI |
| AI step | `ai` | browser, http | `instruction` Instruction |
| Ask AI to decide | `decide` | browser, http | `decide` Question for AI, `choices` Choices |
