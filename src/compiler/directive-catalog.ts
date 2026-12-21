export type AiDirectiveGroup = 'Navigation' | 'Pointer' | 'Input' | 'Scrolling' | 'Assertions and waits' | 'Windows and frames' | 'Variables and output' | 'Flow control';

export type AiDirective = {
  readonly id: string;
  readonly group: AiDirectiveGroup;
  readonly aliases: readonly string[];
  readonly intent: string;
  readonly example: string;
  /** UTF-16 offsets into `example`, in editing order. */
  readonly placeholders: readonly { start: number; end: number; label: string }[];
  readonly evalIds: readonly [string, ...string[]];
};

type Draft = Omit<AiDirective, 'id' | 'placeholders'> & { parts?: readonly [text: string, label: string][] };

function define<const K extends string>(rows: Record<K, Draft>): Readonly<Record<K, AiDirective>> {
  const catalog = {} as Record<K, AiDirective>;
  for (const id of Object.keys(rows) as K[]) {
    const { parts = [], ...row } = rows[id];
    let cursor = 0;
    const placeholders = parts.map(([text, label]) => {
      const start = row.example.indexOf(text, cursor);
      if (start < 0) throw new Error(`Missing AI directive example argument: ${id}/${label}`);
      cursor = start + text.length;
      return { start, end: cursor, label };
    });
    catalog[id] = { id, ...row, placeholders };
  }
  return catalog;
}

/** Browser-safe editor vocabulary; examples use the existing natural-language compiler. */
export const AI_DIRECTIVES = define({
  go: { group: 'Navigation', aliases: ['go to', 'navigate'], intent: 'Navigate to a URL', example: 'Go to https://shop.example.com', parts: [['https://shop.example.com', 'URL']], evalIds: ['NAV-001', 'NAV-002'] },
  clearCookies: { group: 'Navigation', aliases: ['clear cookies'], intent: 'Clear browser cookies', example: 'Clear the cookies', evalIds: ['OUT-005'] },
  click: { group: 'Pointer', aliases: ['click', 'tap'], intent: 'Click an element', example: 'Click the Sign in button', parts: [['Sign in button', 'element']], evalIds: ['CLK-001', 'CLK-002'] },
  doubleClick: { group: 'Pointer', aliases: ['double-click'], intent: 'Double-click an element', example: 'Double-click the Quarterly summary file', parts: [['Quarterly summary file', 'element']], evalIds: ['PTR-005'] },
  contextClick: { group: 'Pointer', aliases: ['right-click', 'context menu'], intent: 'Right-click an element', example: 'Right-click the Quarterly summary.pdf file', parts: [['Quarterly summary.pdf file', 'element']], evalIds: ['PTR-003'] },
  mouseDown: { group: 'Pointer', aliases: ['press and hold', 'mouse down'], intent: 'Press and hold the mouse button', example: 'Press and hold the mouse button on Refresh', parts: [['Refresh', 'element']], evalIds: ['PTR-006'] },
  mouseUp: { group: 'Pointer', aliases: ['release mouse', 'mouse up'], intent: 'Release the mouse button', example: 'Release the mouse button over Export', parts: [['Export', 'element']], evalIds: ['PTR-007'] },
  mouseOver: { group: 'Pointer', aliases: ['hover', 'mouse over'], intent: 'Move the pointer onto an element', example: 'Hover over the Products menu', parts: [['Products menu', 'element']], evalIds: ['PTR-001', 'PTR-002'] },
  mouseOut: { group: 'Pointer', aliases: ['mouse out', 'move away'], intent: 'Move the pointer away from an element', example: 'Move the mouse away from the Products menu', parts: [['Products menu', 'element']], evalIds: ['PTR-008'] },
  submit: { group: 'Input', aliases: ['submit'], intent: 'Submit a form', example: 'Submit the search form', parts: [['search form', 'form']], evalIds: ['INP-007'] },
  type: { group: 'Input', aliases: ['type', 'fill', 'enter'], intent: 'Type text into a field', example: 'Type running shoes into the search box', parts: [['running shoes', 'text'], ['search box', 'field']], evalIds: ['INP-008', 'INP-001'] },
  typeSecret: { group: 'Input', aliases: ['type secret', 'use secret'], intent: 'Type a saved secret by name, not its value', example: 'Type the password using the secret LOGIN_PASSWORD', parts: [['password', 'field'], ['LOGIN_PASSWORD', 'secret name']], evalIds: ['INP-003'] },
  keys: { group: 'Input', aliases: ['press key', 'keyboard'], intent: 'Press a key in a field', example: 'Press Enter in the username field', parts: [['Enter', 'key'], ['username field', 'field']], evalIds: ['INP-006', 'INP-020'] },
  select: { group: 'Input', aliases: ['select', 'choose'], intent: 'Choose an option in a dropdown', example: 'Select Svenska in the language dropdown', parts: [['Svenska', 'option'], ['language dropdown', 'field']], evalIds: ['INP-005', 'INP-014'] },
  editContent: { group: 'Input', aliases: ['edit content', 'type into editor'], intent: 'Edit a contenteditable area', example: 'Type Action items into the Meeting notes', parts: [['Action items', 'text'], ['Meeting notes', 'editable area']], evalIds: ['INP-019'] },
  scriptEval: { group: 'Scrolling', aliases: ['scroll', 'scroll down'], intent: 'Scroll the page', example: 'Scroll down 2 pages', parts: [['2', 'pages']], evalIds: ['SCR-003', 'SCR-017'] },
  pauseFor: { group: 'Assertions and waits', aliases: ['wait', 'pause'], intent: 'Wait for a fixed duration', example: 'Wait 5 seconds', parts: [['5', 'seconds']], evalIds: ['WAI-001', 'WAI-002'] },
  waitFor: { group: 'Assertions and waits', aliases: ['wait for', 'wait until'], intent: 'Wait for an element state', example: 'Wait for the spinner to disappear', parts: [['spinner', 'element'], ['disappear', 'state']], evalIds: ['WAI-004', 'WAI-005'] },
  assertText: { group: 'Assertions and waits', aliases: ['check text', 'verify text'], intent: 'Check the text of an element', example: 'Check the status is Paid', parts: [['status', 'element'], ['Paid', 'expected text']], evalIds: ['AST-008', 'AST-007'] },
  assertValue: { group: 'Assertions and waits', aliases: ['check value', 'verify value'], intent: 'Check the value of a field', example: 'Make sure the quantity is 1', parts: [['quantity', 'field'], ['1', 'expected value']], evalIds: ['AST-010', 'AST-009'] },
  assertTitle: { group: 'Assertions and waits', aliases: ['check title', 'verify title'], intent: 'Check the document title', example: 'Verify the page title is Sign in - Acme Shop', parts: [['Sign in - Acme Shop', 'expected title']], evalIds: ['AST-006', 'NAV-014'] },
  assertEval: { group: 'Assertions and waits', aliases: ['check URL', 'assert page state'], intent: 'Check a page condition such as the current URL', example: 'Check that the URL contains /checkout', parts: [['/checkout', 'URL fragment']], evalIds: ['AST-014', 'AST-013'] },
  assertPageContains: { group: 'Assertions and waits', aliases: ['page contains', 'ensure page says'], intent: 'Check for text anywhere on the page', example: 'Ensure the page contains the text order confirmed, ignoring case', parts: [['order confirmed', 'expected text']], evalIds: ['AST-004', 'AST-003'] },
  openWindow: { group: 'Windows and frames', aliases: ['open window', 'new tab'], intent: 'Open a new window at a URL', example: 'Open a new window with https://help.example.com', parts: [['https://help.example.com', 'URL']], evalIds: ['WIN-001', 'WIN-008'] },
  switchWindow: { group: 'Windows and frames', aliases: ['switch window', 'switch tab'], intent: 'Switch to another window', example: 'Switch to the second window', parts: [['second', 'window']], evalIds: ['WIN-002', 'WIN-003'] },
  closeWindow: { group: 'Windows and frames', aliases: ['close window', 'close tab'], intent: 'Close a window', example: 'Close the current window', parts: [['current', 'window']], evalIds: ['WIN-004', 'WIN-005'] },
  switchFrame: { group: 'Windows and frames', aliases: ['switch frame', 'iframe'], intent: 'Switch to a frame', example: 'Switch to the secure payment frame', parts: [['secure payment frame', 'frame']], evalIds: ['WIN-009', 'WIN-010'] },
  maximizeWindow: { group: 'Windows and frames', aliases: ['maximize', 'maximize window'], intent: 'Maximize the browser window', example: 'Maximize the window', evalIds: ['WIN-007'] },
  resizeWindow: { group: 'Windows and frames', aliases: ['resize window', 'resize viewport'], intent: 'Resize the browser window', example: 'Resize the window to 1280 by 720', parts: [['1280', 'width'], ['720', 'height']], evalIds: ['WIN-006'] },
  storeText: { group: 'Variables and output', aliases: ['remember text', 'store text'], intent: 'Store the text of an element', example: 'Remember the order number as ORDER', parts: [['order number', 'element'], ['ORDER', 'variable']], evalIds: ['VAR-001', 'VAR-002'] },
  storeValue: { group: 'Variables and output', aliases: ['remember value', 'store value'], intent: 'Store the value of a field', example: 'Remember what is typed in the receipt email field as EMAIL', parts: [['receipt email field', 'field'], ['EMAIL', 'variable']], evalIds: ['VAR-003'] },
  storeTitle: { group: 'Variables and output', aliases: ['store title', 'remember title'], intent: 'Store the page title', example: 'Store the page title as TITLE', parts: [['TITLE', 'variable']], evalIds: ['VAR-004'] },
  storeString: { group: 'Variables and output', aliases: ['set variable', 'store text value'], intent: 'Assign literal text to a variable', example: 'Set GREETING to Hello world', parts: [['GREETING', 'variable'], ['Hello world', 'text']], evalIds: ['VAR-005'] },
  storeEval: { group: 'Variables and output', aliases: ['compute value', 'calculate value'], intent: 'Store a computed value', example: 'Store the number of items on the page as ITEM_COUNT', parts: [['number of items', 'expression'], ['ITEM_COUNT', 'variable']], evalIds: ['VAR-009'] },
  storeCookie: { group: 'Variables and output', aliases: ['remember cookie', 'store cookie'], intent: 'Remember a cookie', example: 'Remember the cookie session_id as @mycookie', parts: [['session_id', 'cookie'], ['@mycookie', 'variable']], evalIds: ['VAR-016'] },
  storeAttribute: { group: 'Variables and output', aliases: ['remember attribute'], intent: 'Remember an element attribute', example: 'Remember the href of the Invoice link as @url', parts: [['href', 'attribute'], ['Invoice link', 'element'], ['@url', 'variable']], evalIds: ['VAR-017'] },
  storeUrl: { group: 'Variables and output', aliases: ['remember URL', 'store URL'], intent: 'Remember the URL or a query parameter', example: 'Remember the order query parameter as @id', parts: [['order', 'parameter'], ['@id', 'variable']], evalIds: ['VAR-018'] },
  storeStorage: { group: 'Variables and output', aliases: ['remember storage'], intent: 'Remember a storage value', example: 'Remember localStorage token as @t', parts: [['token', 'key'], ['@t', 'variable']], evalIds: ['VAR-019'] },
  setCookie: { group: 'Variables and output', aliases: ['set cookie'], intent: 'Set a cookie', example: 'Set cookie session_id to @mycookie', parts: [['session_id', 'cookie'], ['@mycookie', 'value']], evalIds: ['VAR-020'] },
  resetVariables: { group: 'Variables and output', aliases: ['reset variables'], intent: 'Reset variables to their initial values', example: 'Reset all variables', evalIds: ['VAR-021'] },
  echoString: { group: 'Variables and output', aliases: ['echo', 'print', 'log'], intent: 'Print text in test output', example: 'Print the message checkpoint reached', parts: [['checkpoint reached', 'message']], evalIds: ['OUT-001', 'OUT-002'] },
  screenshot: { group: 'Variables and output', aliases: ['screenshot', 'capture'], intent: 'Capture a browser screenshot', example: 'Take a screenshot', evalIds: ['OUT-003'] },
  if: { group: 'Flow control', aliases: ['if', 'condition'], intent: 'Execute indented steps only if the condition holds', example: 'If the cookie banner is visible:\n  Click Accept all cookies', parts: [['the cookie banner is visible', 'condition'], ['Click Accept all cookies', 'step']], evalIds: ['FLW-001'] },
  else: { group: 'Flow control', aliases: ['otherwise', 'else'], intent: 'Run these steps when the preceding If condition is false', example: 'Otherwise:\n  Scroll to the bottom of the screen', parts: [['Scroll to the bottom of the screen', 'step']], evalIds: ['FLW-002'] },
  loop: { group: 'Flow control', aliases: ['repeat', 'loop'], intent: 'Repeat indented steps a fixed number of times', example: 'Repeat 5 times:\n  Scroll down one page', parts: [['5', 'count'], ['Scroll down one page', 'step']], evalIds: ['FLW-005', 'FLW-006'] },
});

/**
 * Editor examples a local compile cannot honour: `miniperf project import-ai` refuses them (sensitive-instruction guard) because a
 * compiled instruction only produces go, click, wait, type, a text check or a key press. Write the YAML step instead.
 */
export const HOSTED_ONLY_DIRECTIVES = ['clearCookies', 'typeSecret', 'storeCookie', 'storeStorage', 'setCookie'] as const;
