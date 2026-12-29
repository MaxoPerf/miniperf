// The list of steps for editors: menus, forms and examples are drawn from it.
// It describes what the engine accepts and never decides. test/step-catalog.test.mjs compares the two.
// This file must load in a browser, so it imports nothing.
//
// How an editor writes a step:
// - a field named like the step key is the value of the key (`repeat: 3`). The other fields of such a step are written beside the key;
// - else the fields are written inside the mapping under the key, and the `short` field may stand alone (`go: URL`);
// - the first field of the `item` of a map is the name of the entry;
// - a variant with an empty `is` is the plain value itself.

export type FieldKind = 'text' | 'number' | 'boolean' | 'choice' | 'duration' | 'locator' | 'file' | 'secret' | 'code' | 'json' | 'group' | 'oneOf' | 'map' | 'list' | 'steps' | 'flow' | 'inputs' | 'outputs';
export type StepGroup = 'navigation' | 'interaction' | 'wait' | 'assertion' | 'store' | 'output' | 'control' | 'requests' | 'ai';
export type StepChoice = string | number | { value: string | number; label: string };
export interface StepField {
  name: string; label: string; kind: FieldKind; /** The field gives a name to a value, for later steps. */ defines?: true; required?: true; short?: true; section?: string; part?: string;
  choices?: readonly StepChoice[]; many?: true; min?: number; max?: number; default?: string | number | boolean; help: string;
  /** Other spellings of the same key. */
  aliases?: readonly string[];
  fields?: readonly StepField[]; start?: Record<string, unknown>;
  variants?: readonly { label: string; is: string; fields: readonly StepField[] }[];
  item?: readonly StepField[]; oneOnly?: string;
  /** When the field is allowed: `with` and `without` are other fields of the row that must be there, or must not. */
  needs?: { method?: readonly string[]; with?: readonly string[]; without?: readonly string[]; not?: Record<string, unknown>; help: string };
  /** Absent: wherever the step runs. */
  runsIn?: readonly ['browser'] | readonly ['http'];
}
export interface StepEntry {
  /** As written in the file. */
  key: string;
  aliases?: readonly string[];
  group: StepGroup; label: string; help: string;
  fields: readonly StepField[];
  /** Nested step lists. `cases.*` is one list for each case. */
  slots?: readonly string[];
  /** The step can have `save`. */
  saves?: true;
  runsIn: readonly ('browser' | 'http')[];
  form?: false;
  /** YAML of one step. */
  example: string;
  /** First published version whose engine runs this step. */
  since: string;
}

type Extra = Partial<Omit<StepField, 'name' | 'kind' | 'label'>>;
const field = (name: string, kind: FieldKind, label: string, extra: Extra = {}): StepField => ({ name, kind, label, help: '', ...extra });
const required = true;
const defines = true;

const locatorKinds: StepChoice[] = [
  { value: 'css', label: 'CSS' }, { value: 'id', label: 'ID' }, { value: 'name', label: 'Name' }, { value: 'xpath', label: 'XPath' },
  { value: 'linktext', label: 'Link text' }, { value: 'role', label: 'Role' }, { value: 'label', label: 'Label' },
  { value: 'placeholder', label: 'Placeholder' }, { value: 'testId', label: 'Test ID' }, { value: 'text', label: 'Text' },
];
const locator = (name = 'locators', label = 'Find by') => field(name, 'locator', label, { required, short: true, choices: locatorKinds });
const point = (name: string, label: string) => field(name, 'group', label,
  { fields: [field('x', 'number', 'X', { required }), field('y', 'number', 'Y', { required })] });
const variables = field('vars', 'group', 'Variables of the script', { start: {}, fields: [
  field('read', 'list', 'Reads', { help: 'Names of variables. The code uses them as vars.name' }), field('write', 'list', 'Sets', { defines }),
  field('reset', 'list', 'Resets')] });
const mustExist = field('required', 'boolean', 'Must be found', { help: 'The step fails when there is nothing to read' });
const timeout = field('timeout', 'duration', 'Timeout');
const expected = field('expected', 'text', 'Expected', { required, short: true });

const kebab = (key: string) => key.replace(/[A-Z]/g, letter => '-' + letter.toLowerCase());
type Options = { aliases?: string[]; slots?: string[]; saves?: true; runsIn?: StepEntry['runsIn']; form?: false; since?: string };
function step(group: StepGroup, key: string, label: string, help: string, fields: StepField[], example: string, options: Options = {}): StepEntry {
  const names = [key, ...options.aliases ?? []];
  const aliases = [...new Set([...names, ...names.map(kebab)])].filter(name => name !== key);
  return { key, group, label, help, fields, example, runsIn: ['browser'], since: '0.1.43', ...options, ...(aliases.length && { aliases }) };
}
const both: StepEntry['runsIn'] = ['browser', 'http'];
const saves = true as const;
const onElement = (group: StepGroup, key: string, label: string, help: string, options: Options = {}) =>
  step(group, key, label, help, [locator()], key + ": {css: '#element'}", options);

const navigation = [
  step('navigation', 'go', 'Go to URL', 'Opens a page.', [field('url', 'text', 'URL', { required, short: true })], 'go: https://example.com'),
  step('navigation', 'openWindow', 'Open window', 'Opens a page in a new window.',
    [field('target', 'text', 'Target', { required, short: true, aliases: ['url'] })], 'openWindow: https://example.com'),
  step('navigation', 'switchWindow', 'Switch window', 'Goes to another window, by its number from 0.',
    [field('target', 'text', 'Target', { required, short: true })], 'switchWindow: 1'),
  step('navigation', 'closeWindow', 'Close window', 'Closes a window. Without a number it closes the current one.',
    [field('target', 'text', 'Target', { short: true })], 'closeWindow:'),
  step('navigation', 'switchFrame', 'Switch frame', 'Goes into a frame, to its parent or back to the page.',
    [field('target', 'text', 'Target', { required, short: true })], 'switchFrame: default'),
  step('navigation', 'maximizeWindow', 'Maximize window', 'Makes the window as large as the screen.', [], 'maximizeWindow:'),
  step('navigation', 'resizeWindow', 'Resize window', 'Sets the size of the page.',
    [field('width', 'number', 'Width', { required, min: 1 }), field('height', 'number', 'Height', { required, min: 1 })],
    'resizeWindow: {width: 1280, height: 720}'),
  step('navigation', 'back', 'Go back', 'Goes to the previous page.', [], 'back:'),
  step('navigation', 'forward', 'Go forward', 'Goes to the next page.', [], 'forward:'),
  step('navigation', 'reload', 'Reload page', 'Loads the page again.', [], 'reload:'),
];

const typed = (key: string, label: string, help: string, kind: FieldKind = 'text') =>
  step('interaction', key, label, help, [locator(), field('value', kind, 'Text', { required, aliases: ['text'] })],
    key + ": {css: '#field', value: hello}");

const interaction = [
  onElement('interaction', 'click', 'Click', 'Clicks an element.'),
  onElement('interaction', 'doubleClick', 'Double click', 'Clicks an element twice.'),
  onElement('interaction', 'contextClick', 'Context click', 'Clicks an element with the right button.'),
  onElement('interaction', 'mouseDown', 'Mouse down', 'Presses the mouse button on an element.'),
  onElement('interaction', 'mouseUp', 'Mouse up', 'Releases the mouse button on an element.'),
  onElement('interaction', 'hover', 'Mouse over', 'Moves the pointer onto an element.', { aliases: ['mouseOver'] }),
  onElement('interaction', 'mouseOut', 'Mouse out', 'Moves the pointer away from an element.'),
  onElement('interaction', 'submit', 'Submit', 'Sends the form of an element.'),
  typed('type', 'Type', 'Fills a field with text.'),
  typed('typeSecret', 'Type secret', 'Fills a field with a secret.', 'secret'),
  step('interaction', 'press', 'Send keys', 'Presses a key on an element.',
    [locator(), field('key', 'text', 'Key', { required })], "press: {css: '#search', key: Enter}", { aliases: ['keys'] }),
  step('interaction', 'select', 'Select option', 'Chooses an option of a list.',
    [locator(), field('option', 'text', 'Option', { required, aliases: ['value'] })], "select: {css: '#country', option: DE}"),
  typed('editContent', 'Edit content', 'Fills an editable area of the page.'),
  step('interaction', 'drag', 'Drag and drop', 'Drags one element onto another.',
    [locator('source', 'Source locators'), locator('target', 'Target locators'), point('sourcePosition', 'Start point'),
      point('targetPosition', 'End point'), field('points', 'json', 'Points of the path')],
    "drag: {source: {css: '#card'}, target: {css: '#column'}}"),
  onElement('interaction', 'check', 'Check a box', 'Checks a box or an option.'),
  onElement('interaction', 'uncheck', 'Uncheck a box', 'Clears a box.'),
  onElement('interaction', 'scroll', 'Scroll', 'Scrolls until an element is in view.'),
  step('interaction', 'upload', 'Upload a file', 'Puts a file into a file field.',
    [locator('locators', 'Field'), field('file', 'file', 'File', { required, oneOnly: 'file', aliases: ['path'] }),
      field('files', 'file', 'Several files', { many: true, oneOnly: 'file' }),
      field('chooser', 'boolean', 'Click to open the file picker')],
    "upload: {css: 'input[type=file]', file: avatar.png}"),
  step('interaction', 'download', 'Download a file', 'Clicks an element and keeps the file that it downloads.',
    [locator(), field('file', 'text', 'File name', { required })], "download: {css: '#export', file: report.csv}", { saves }),
  step('interaction', 'dialog', 'Answer a dialog', 'Says how to answer the next dialog of the page.',
    [field('mode', 'choice', 'Answer', { required, short: true, choices: [{ value: 'accept', label: 'Accept' }, { value: 'dismiss', label: 'Dismiss' }] }),
      field('prompt', 'text', 'Text of the answer')],
    'dialog: accept'),
];

const waits = [
  // The form is about elements, so it is for a browser. `waitFor` with a question for AI also runs in an HTTP test and is not part of this form.
  step('wait', 'wait', 'Wait for', 'Waits until an element is in a state.',
    [locator(), field('condition', 'choice', 'Wait condition', { default: 'visible', choices: [
      { value: 'visible', label: 'Visible' }, { value: 'present', label: 'Present' }, { value: 'clickable', label: 'Clickable' },
      { value: 'notvisible', label: 'Not visible' }, { value: 'notpresent', label: 'Not present' }, { value: 'notclickable', label: 'Not clickable' }] }),
    timeout, field('message', 'text', 'Message on the page')],
    "wait: {css: '#done', condition: visible, timeout: 10s}", { aliases: ['waitFor'] }),
  step('wait', 'pauseFor', 'Pause', 'Waits for a fixed time.', [field('duration', 'duration', 'Duration', { required, short: true })], 'pauseFor: 1s'),
];

const assertion = [
  step('assertion', 'assertText', 'Assert text', 'Checks the text of an element.', [locator(), expected],
    "assertText: {css: h1, expected: Welcome}"),
  step('assertion', 'assertValue', 'Assert value', 'Checks the value of a field.', [locator(), expected],
    "assertValue: {css: '#email', expected: user@example.com}"),
  step('assertion', 'assertTitle', 'Assert title', 'Checks the title of the page.', [expected], 'assertTitle: Home'),
  step('assertion', 'assertEval', 'Assert JavaScript', 'Checks that an expression in the page is true.',
    [field('expression', 'code', 'Expression', { required, short: true }), variables], "assertEval: 'document.title.length > 0'"),
  step('assertion', 'assertPageContains', 'Assert page contains', 'Checks that the page shows a text.',
    [field('text', 'text', 'Text', { required, short: true }),
      field('match', 'choice', 'Match', { default: 'contains', choices: [{ value: 'contains', label: 'Contains' }, { value: 'regex', label: 'Regular expression' }] }),
      field('ignoreCase', 'boolean', 'Ignore case'), field('negate', 'boolean', 'Page must NOT contain it')],
    'assertPageContains: Order confirmed'),
  step('assertion', 'assert', 'Assert condition', 'Checks a condition, or the text of an element.',
    [field('assert', 'code', 'Condition', { required, short: true })], 'assert: \'${status} == "ready"\'', { runsIn: both }),
];

const stores = [
  step('store', 'storeCookie', 'Remember cookie', 'Keeps the value of a cookie.',
    [field('cookie', 'text', 'Cookie name', { required, short: true }), mustExist], 'storeCookie: session', { saves }),
  step('store', 'setCookie', 'Set cookie', 'Sets the cookie on the current page\u2019s domain.',
    [field('cookie', 'text', 'Cookie name', { required }), field('value', 'text', 'Value', { required }), field('url', 'text', 'URL')],
    'setCookie: {cookie: consent, value: accepted}'),
  step('store', 'storeAttribute', 'Remember attribute', 'Keeps an attribute of an element.',
    [locator(), field('attribute', 'text', 'Attribute', { required }), mustExist], "storeAttribute: {css: a.next, attribute: href}", { saves }),
  step('store', 'storeUrl', 'Remember URL', 'Keeps the address of the page, or one query parameter of it.',
    [field('queryParam', 'text', 'Query parameter', { help: 'Empty remembers the full URL' }), mustExist], 'storeUrl:', { saves }),
  step('store', 'storeStorage', 'Remember storage', 'Keeps a value of the browser storage.',
    [field('area', 'choice', 'Storage', { required, choices: [{ value: 'local', label: 'Local storage' }, { value: 'session', label: 'Session storage' }] }),
      field('key', 'text', 'Key', { required }), mustExist],
    'storeStorage: {area: local, key: token}', { saves }),
  step('store', 'resetVariables', 'Reset variables', 'Sets variables back to their start values.',
    [field('resetVariables', 'list', 'Reset', { required, short: true, help: 'A variable goes back to its start value. Without one it becomes unset.' })],
    'resetVariables: [token]', { runsIn: both }),
  step('store', 'storeText', 'Remember text', 'Keeps the text of an element.', [locator(), mustExist], "storeText: {css: h1}", { saves }),
  step('store', 'storeValue', 'Remember value', 'Keeps the value of a field.', [locator(), mustExist], "storeValue: {css: '#total'}", { saves }),
  step('store', 'storeTitle', 'Remember title', 'Keeps the title of the page.', [], 'storeTitle:', { saves }),
  step('store', 'storeString', 'Store string', 'Keeps a text.', [field('value', 'text', 'Value', { required, short: true })], 'storeString: hello', { saves }),
  step('store', 'storeEval', 'Store JavaScript', 'Keeps the result of an expression in the page.',
    [field('expression', 'code', 'Expression', { required, short: true }), variables], 'storeEval: document.title', { saves }),
  step('store', 'read', 'Read', 'Keeps the text or an attribute of an element.',
    [locator(), field('attribute', 'text', 'Attribute'), mustExist], "read: {css: h1}", { saves }),
];

const output = [
  step('output', 'clearCookies', 'Clear cookies', 'Removes all cookies of the browser.', [], 'clearCookies:'),
  step('output', 'screenshot', 'Screenshot', 'Takes a picture of the page.',
    [field('name', 'text', 'Name', { short: true, aliases: ['path'] }), field('fullPage', 'boolean', 'Full page')], 'screenshot: home.png'),
  step('output', 'scriptEval', 'Run JavaScript', 'Runs code in the page.',
    [field('code', 'code', 'JavaScript', { required, short: true }), variables], "scriptEval: window.scrollTo(0, 0)", { saves }),
  step('output', 'echoString', 'Echo string', 'Writes a text to the output.', [field('text', 'text', 'Text', { required, short: true })], 'echoString: done'),
];

const list = (name: string, label: string, extra: Extra = {}) => field(name, 'list', label, extra);
const maxAttempts = field('maxAttempts', 'number', 'Most tries', { min: 1, max: 30 });
const interval = field('interval', 'duration', 'Wait between tries');
const refresh = field('refresh', 'group', 'Ask again with',
  { help: 'The request that gets the new state. An HTTP test needs it', runsIn: ['http'], fields: [
    field('url', 'text', 'URL', { required }), field('method', 'choice', 'Method', { choices: ['GET', 'HEAD'], default: 'GET' })] });
const question = (name: string) => field(name, 'text', 'Question for AI', { required, short: true, help: 'Ends with a question mark' });
// A loop counts or asks AI. The engine refuses a mix.
const asks = (item: StepField): StepField => ({ ...item, needs: { with: ['until'], help: 'Fill in “Stop when AI answers yes” first' } });
const counts = { needs: { without: ['until'], help: 'Not together with “Stop when AI answers yes”' } };
const wholeFrom = (name: string, label: string) => field(name, 'number', label, { min: 0 });

const control = [
  step('control', 'transaction', 'Transaction', 'Groups steps and measures their time together.',
    [field('transaction', 'text', 'Name', { required, short: true })], "transaction: Checkout\nsteps: [{echoString: pay}]",
    { slots: ['steps'], runsIn: both }),
  step('control', 'if', 'If / Else', 'Runs steps when a condition is true, else other steps.',
    [field('if', 'code', 'Condition', { required, short: true })], "if: true\nthen: [{echoString: yes}]", { slots: ['then', 'else'], runsIn: both }),
  step('control', 'repeat', 'Loop', 'Runs steps a number of times.',
    [field('counter', 'group', 'Counter', { ...counts, start: { name: 'i', start: 1, step: 1 }, fields: [
      field('name', 'text', 'Variable', { required, defines }), field('start', 'number', 'Start', { required }), field('step', 'number', 'Step')] }),
    field('repeat', 'number', 'Times', { required, short: true, min: 0 }), field('index', 'text', 'Name of the position', { ...counts, defines }),
    field('until', 'text', 'Stop when AI answers yes', { help: 'A question that ends with a question mark. It needs a timeout, and in an HTTP test also “Ask again with”' }),
    asks(timeout), asks(interval), asks(refresh)],
    "repeat: 3\nsteps: [{echoString: again}]", { slots: ['steps'], runsIn: both }),
  step('control', 'for-each', 'For each element',
    'Elements of the page, rows of a CSV file or a list. In an HTTP test: rows or a list.',
    [field('for-each', 'oneOf', 'Repeat over', { required, variants: [
      { label: 'Elements of the page', is: 'elements', fields: [locator('elements', 'Find by')] },
      { label: 'Loop over data', is: 'file', fields: [field('file', 'file', 'Data file', { required }), wholeFrom('from', 'From row'), wholeFrom('to', 'To row')] },
      { label: 'A list', is: '', fields: [list('for-each', 'Values', { required })] }] }),
    field('as', 'text', 'Variable', { default: 'item', defines }), field('index', 'text', 'Name of the position', { defines })],
    "for-each: [one, two]\nas: item\nsteps: [{echoString: '${item}'}]", { slots: ['steps'], runsIn: both, aliases: ['forEach'] }),
  step('ai', 'while', 'While', 'Runs steps as long as AI answers yes.',
    [question('while'), { ...maxAttempts, required }, { ...timeout, required }, interval, refresh],
    "while: Is there a next page?\nmaxAttempts: 3\ntimeout: 30s\nsteps: [{click: {css: a.next}}]", { slots: ['steps'], runsIn: both }),
  step('ai', 'switch', 'Switch', 'Asks AI which case fits, and runs its steps.',
    [question('switch')],
    "switch: Which plan is selected?\ncases:\n  free: [{echoString: free}]\n  paid: [{echoString: paid}]",
    { slots: ['cases.*', 'otherwise'], runsIn: both }),
  step('control', 'use', 'Use a flow', 'Runs the steps of a flow file.',
    [field('use', 'flow', 'Flow', { required, short: true }), field('with', 'inputs', 'Inputs'), field('save', 'outputs', 'Results')], 'use: login', { saves, runsIn: both }),
  step('control', 'call', 'Call a function', 'Calls a function of a tool.',
    [], 'call: shop.total\nwith: {}', { saves, runsIn: both, form: false }),
  step('control', 'plugin', 'Plugin step', 'Runs a step of a plugin.', [], "plugin: shop:step", { saves, runsIn: both, form: false }),
  step('control', 'publish', 'Publish a value', 'Gives a value to all users.', [], 'publish: {name: token, value: ready}', { saves, runsIn: both, form: false }),
  step('control', 'await', 'Wait for a value', 'Waits for a value that a user published.', [], 'await: {variable: token, timeout: 10s}', { saves, runsIn: both, form: false }),
  step('control', 'increment', 'Add to a counter', 'Adds to a counter that all users share.', [], 'increment: {name: orders, by: 1}', { saves, runsIn: both, form: false }),
  step('control', 'push', 'Add to a queue', 'Puts a value into a queue that all users share.', [], 'push: {queue: orders, value: one}', { saves, runsIn: both, form: false }),
  step('control', 'pop', 'Take from a queue', 'Takes the next value of a shared queue.', [], 'pop: {queue: orders, timeout: 10s}', { saves, runsIn: both, form: false }),
  step('control', 'barrier', 'Wait for other users', 'Waits until a number of users arrive.', [], 'barrier: {name: start, count: 2, timeout: 10s}', { saves, runsIn: both, form: false }),
];

const method = field('method', 'choice', 'Method', { section: 'Request', default: 'GET', choices: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'] });
const body = (name: string, kind: FieldKind, label: string, extra: Extra = {}) => field(name, kind, label, { section: 'Body', oneOnly: 'body', ...extra });
const fallback = field('default', 'text', 'Default');
const extractFrom = (is: string, label: string, help = '') => ({ label, is, fields: [field(is, 'text', label, { required, help }), fallback] });
const extract = field('extract', 'map', 'Extract', { aliases: ['extract-jsonpath', 'extract-regexp', 'extract-xpath', 'extract-css-jquery'], item: [
  field('name', 'text', 'Remember as', { required, defines }),
  field('from', 'oneOf', 'From', { required, variants: [
    extractFrom('jsonpath', 'JSON path', 'For example $.id'), extractFrom('regex', 'Pattern'),
    extractFrom('header', 'From header'), extractFrom('cookie', 'From cookie')] })] });
const timing = { section: 'Settings', part: 'Timing' };
const redirects = { section: 'Settings', part: 'Redirects and cookies' };
const bodies = ['json', 'form', 'multipart', 'body'];

const request = step('requests', 'request', 'Send a request', 'Sends an HTTP request and checks the response.', [
  method,
  field('url', 'text', 'URL', { section: 'Request', required, short: true }),
  field('label', 'text', 'Label', { section: 'Request' }),
  field('params', 'map', 'Query parameters', { section: 'Query', aliases: ['query'] }),
  field('auth', 'oneOf', 'Authentication', { section: 'Headers', variants: [
    { label: 'Bearer token', is: 'bearer', fields: [field('bearer', 'secret', 'Token', { required })] },
    { label: 'User and password', is: 'username', fields: [field('username', 'text', 'User', { required }), field('password', 'secret', 'Password', { required })] }] }),
  field('headers', 'map', 'Headers', { section: 'Headers' }),
  field('sign', 'group', 'Signature', { section: 'Headers', help: 'Signs the request with a secret', start: { secret: '${secret.SIGNING_SECRET}' },
    needs: { without: ['multipart'], help: 'A signature cannot cover a list of files' },
    fields: [field('secret', 'secret', 'Secret', { required }), field('header', 'text', 'Header', { default: 'x-signature' })] }),
  body('json', 'json', 'JSON'),
  body('form', 'map', 'Form'),
  body('multipart', 'map', 'Files', { item: [
    field('name', 'text', 'Name', { required }),
    field('value', 'oneOf', 'Content', { required, variants: [
      { label: 'Text', is: '', fields: [field('value', 'text', 'Value', { required })] },
      { label: 'File', is: 'filename', fields: [field('filename', 'text', 'File name', { required }), field('content', 'text', 'Content', { required }),
        field('type', 'text', 'Type'), field('encoding', 'choice', 'Encoding', { choices: ['base64', 'utf8'] })] }] })] }),
  body('body', 'code', 'Text'),
  { ...extract, section: 'Extract' },
  list('assert', 'Status, body and header', { section: 'Assertions', aliases: ['status'], item: [
    field('check', 'oneOf', 'Check', { required, variants: [
      { label: 'Status', is: 'status', fields: [field('status', 'number', 'Status', { required, min: 100, max: 599 })] },
      { label: 'Body contains', is: 'contains', fields: [field('contains', 'text', 'Body contains', { required })] },
      { label: 'Body matches', is: 'matches', fields: [list('matches', 'Body matches', { required, help: 'A regular expression' })] },
      { label: 'Header', is: 'subject', fields: [field('subject', 'choice', 'Part of the response', { required, default: 'headers', choices: [{ value: 'headers', label: 'Header' }] }),
        field('contains', 'text', 'Header', { required })] }] })] }),
  list('assert-jsonpath', 'JSON path', { section: 'Assertions', item: [
    field('jsonpath', 'text', 'JSON path', { required, help: 'For example $.id' }), field('expected-value', 'text', 'Expected')] }),
  field('timeout', 'duration', 'Time limit', { ...timing, help: 'For example 10s' }),
  field('thinkTime', 'duration', 'Wait after the request', { ...timing, help: 'For example 1s' }),
  field('followRedirects', 'boolean', 'Follow redirects', { ...redirects, default: true, aliases: ['follow-redirects'] }),
  field('cookies', 'boolean', 'Keep cookies', { ...redirects, default: true }),
  field('cookieTransfer', 'choice', 'Share cookies with the browser', { ...redirects, runsIn: ['browser'],
    needs: { not: { cookies: false }, help: 'Turn on "Keep cookies" first' },
    choices: [{ value: 'from-browser', label: 'From the browser' }, { value: 'to-browser', label: 'To the browser' }, { value: 'both', label: 'Both' }] }),
  field('retry', 'group', 'Retry', { section: 'Settings', help: 'Tries the request again when the server is busy',
    start: { attempts: 3, delayMs: 1000, statuses: [429, 502, 503, 504] },
    needs: { method: ['GET', 'HEAD'], without: bodies, help: 'Retry works for GET and HEAD requests without a body' },
    fields: [field('attempts', 'number', 'Tries', { required, min: 2, max: 5 }),
      field('delayMs', 'number', 'Wait between tries (ms)', { required, min: 1, max: 60000, help: 'Milliseconds, from 1 to 60000' }),
      field('statuses', 'choice', 'Retry on status', { required, many: true, choices: [429, 502, 503, 504] })] }),
], 'request: https://example.com/items', { runsIn: both });

const protocolExtract: StepField = { ...extract, aliases: ['extract-jsonpath'] };
const protocols = [
  step('requests', 'websocket', 'WebSocket', 'Sends and receives WebSocket messages.', [protocolExtract],
    'websocket: {url: wss://example.com/live, send: [ping]}', { runsIn: both, form: false }),
  step('requests', 'grpc', 'Call over gRPC', 'Calls a gRPC method.', [protocolExtract],
    'grpc: {url: https://example.com:443, proto: shop.proto, method: shop.Shop/List, message: {}}', { runsIn: both, form: false }),
];

const ai = [
  step('ai', 'ai', 'AI step', 'Does what a sentence says.',
    [field('instruction', 'text', 'Instruction', { required, short: true })], 'ai: Click the Buy button', { saves, runsIn: both }),
  step('ai', 'decide', 'Ask AI to decide', 'Keeps the answer of AI to a question.',
    [question('decide'), list('choices', 'Choices', { min: 2, max: 100 })],
    'decide: Is the cart empty?\nsave: empty', { saves, runsIn: both }),
];

/** In the order of the menu. An entry is public: never removed or renamed. */
export const stepCatalog: readonly StepEntry[] = [
  ...navigation, ...interaction, ...waits, ...assertion, ...stores, ...output, ...control, request, ...protocols, ...ai,
];
