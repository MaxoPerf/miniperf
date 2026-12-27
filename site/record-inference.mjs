// Loopback chat-completions fixture for the recorder: serves the library page and answers the visual checks.
// `forest` passes when the cover's evergreen ink is visible; `tiles` passes for the red synthetic tile only;
// A compile request gets the explicit step for a `Click CSS #id` line.
// `lake` passes when at least 3% of the screenshot is lake blue. PORT overrides 41417.
import {createServer} from 'node:http';
import {appendFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {PNG} from 'pngjs';
import {libraryRequest} from '../examples/api/journey/server.mjs';

// Stand-in for the MaxoPerf free runtime (`--runtime-provider maxoperf`): a permit, one passing check, a release.
const permits = new Map();
async function freeRuntime(req, res) {
  let body = '';
  for await (const part of req) body += part;
  const value = JSON.parse(body || '{}');
  const allowance = {remaining: 30, freeRemaining: 30, resetAt: new Date(Date.now() + 86400000).toISOString()};
  const send = reply => res.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify(reply));
  const call = req.url.split('/').at(-1);
  if (call === 'admit') {
    const execution = createHash('sha256').update(JSON.stringify(value)).digest('hex');
    permits.set(execution, value);
    return send({code: 'admitted', execution, token: 'x'.repeat(43), expiresAt: new Date(Date.now() + 600000).toISOString(), ...allowance});
  }
  if (call === 'cancel') return send({code: 'cancelled'});
  return send({code: 'ok', decision: {schemaVersion: 2, observationId: value.observation.observationId, kind: 'assertion', outcome: 'pass'}, ...allowance});
}

createServer(async (req, res) => {
  if (req.url.startsWith('/v1/miniperf/runtime/')) return freeRuntime(req, res);
  if (req.url !== '/v1/chat/completions') return libraryRequest(req, res);
  let body = '';
  for await (const part of req) body += part;
  const {messages, model, response_format} = JSON.parse(body);
  if (process.env.CLIP_INFER_LOG) appendFileSync(process.env.CLIP_INFER_LOG, body.replace(/data:image[^"\\]*/g, 'IMAGE') + '\n');
  if (response_format?.json_schema?.schema?.properties?.judge) {   // judge: an API response against a rubric
    const judge = {score: 0.92, verdict: 'pass', reasoning: 'The summary names the order, its total and a delivery date.'};
    res.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify({choices: [{message: {content: JSON.stringify({judge})}, finish_reason: 'stop'}]}));
    return;
  }
  const asked = typeof messages.at(-1).content === 'string' ? JSON.parse(messages.at(-1).content) : undefined;
  if (asked?.evidence?.consumer) {   // `compile --correlate`: a refused probe names the query parameter it needs
    const {got, earlier} = asked.evidence;
    const parameter = got.body.match(/query parameter (\w+)/)[1];
    const [key, list] = Object.entries(JSON.parse(earlier.at(-1).body))[0];
    const link = {parameter, producer: earlier.at(-1).id, path: `$.${key}[0].${Object.keys(list[0])[0]}`};
    res.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify({choices: [{message: {content: JSON.stringify({link})}, finish_reason: 'stop'}]}));
    return;
  }
  if (asked?.evidence?.marked) {   // `compile --live`: the whole visit. The rule reads the call before the question, here its category field.
    const marked = JSON.parse(asked.evidence.marked);
    const field = marked.response?.body && JSON.parse(marked.response.body).category;
    const predicate = field ? {version: 1, domain: 'http', cases: [{test: {kind: 'json', path: '$.category', equals: 'Clothing'}, value: true}]} : null;
    const reply = asked.rule ? {trusted: true} : {predicate, now: predicate ? field === 'Clothing' : null, type: predicate ? null : 'unclear'};
    res.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify({choices: [{message: {content: JSON.stringify(reply)}, finish_reason: 'stop'}]}));
    return;
  }
  if (asked && !asked.evidence) {   // a compile request: the examples' English lines
    const {instruction, view, allow, question} = asked;
    if (question) {   // auto.yaml: one field answers the first question, the second one needs judgement
      const predicate = question.includes('category')
        ? {version: 1, domain: 'http', cases: [{test: {kind: 'json', path: '$.category', equals: 'Clothing'}, value: true}]} : null;
      const reply = asked.rule ? {trusted: true} : {predicate, now: predicate ? asked.sample?.body.includes('"category":"Clothing"') : null, type: predicate ? null : 'judgement'};
      res.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify({choices: [{message: {content: JSON.stringify(reply)}, finish_reason: 'stop'}]}));
      return;
    }
    const url = allow && instruction?.match(/https?:\/\/\S+/)?.[0];
    if (url) {   // an English line of an HTTP scenario: one request, with the status it expects
      const status = Number(instruction.match(/expect (\d{3})/)?.[1]);
      const step = {request: {method: /^Create\b/.test(instruction) ? 'POST' : 'GET', url, ...(status && {status})}};
      res.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify({choices: [{message: {content: JSON.stringify({steps: [step], left: [], line: 'do'})}, finish_reason: 'stop'}]}));
      return;
    }
    // `Click Reserve` is the hardcover button of /choose; a button named "Reserve book" is #reserve.
    const selector = instruction === 'Click Reserve' ? '#hardcover' : /button (?:named )?"Reserve book"/.test(instruction) ? '#reserve'
      : instruction?.match(/Click (?:CSS )?(#[\w-]+)$/)?.[1];
    const open = instruction.match(/(?:^|\n)Open (http\S+)$/)?.[1];
    const click = open ? [{go: open}] : selector ? [{click: {css: selector}}] : [];
    if (instruction.includes('Reserve the book and check')) {   // compile-on-run.yaml: the click and its two checks
      const check = (id, css, expected) => ({assertText: {locators: [{by: 'id', value: id}, {by: 'css', value: css}], expected}});
      click.push({click: {css: '#reserve'}}, check('status', 'output', 'Reserved'), check('reserve', 'button', 'Reserve book'));
    }
    // With a page in the request the answer ends the line itself.
    const reply = view ? {steps: [...click, {done: true, left: []}], line: 'do'} : {steps: click, left: []};
    res.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify({choices: [{message: {content: JSON.stringify(reply)}, finish_reason: 'stop'}]}));
    return;
  }
  const content = messages.at(-1).content;
  const [text, image] = Array.isArray(content) ? content : [{text: content}];
  const {evidence, instruction = ''} = JSON.parse(text.text);
  const reply = decision => res.writeHead(200, {'content-type': 'application/json'})
    .end(JSON.stringify({choices: [{message: {content: JSON.stringify({decision})}, finish_reason: 'stop'}]}));
  const envelope = {schemaVersion: 2, observationId: evidence.observationId};
  const words = instruction.toLowerCase().match(/[\w-]+/g) ?? [];
  const said = name => name && words.includes(name.toLowerCase());
  const picture = image && PNG.sync.read(Buffer.from(image.image_url.url.split(',')[1], 'base64'));
  if (evidence.response) {   // an HTTP runtime step: follow a link, name a field or judge the body
    if (evidence.mode === 'decide')
      return reply({schemaVersion: 3, observationId: evidence.observationId, kind: 'decision', value: /top-rated/.test(evidence.response.body)});
    const body = JSON.parse(evidence.response.body);
    const fields = Object.entries(body);
    if (evidence.mode === 'act') {
      const link = fields.map(([, value]) => String(value)).find(value => value.includes('/'));
      return reply({...envelope, kind: 'request', method: 'GET', url: new URL(link, evidence.allow.origins[0]).href});
    }
    if (evidence.mode === 'read') return reply({...envelope, kind: 'value', path: '$.' + fields.find(([key]) => said(key))[0]});
    return reply({...envelope, kind: 'assertion', outcome: fields.some(([, value]) => said(String(value)) || value === 'ships today') ? 'pass' : 'fail'});
  }
  const elements = evidence.elements ?? [];
  if (evidence.mode === 'decide') {   // a browser decision about the order page's status
    const status = elements.map(element => element.name).join(' ').match(/\b(pending|confirmed|cancelled)\b/)?.[1];
    const value = words.includes('confirmed') ? status === 'confirmed' : words.includes('pending') ? status === 'pending' : status;
    return reply({schemaVersion: 3, observationId: evidence.observationId, kind: 'decision', value});
  }
  if (evidence.mode && evidence.mode !== 'assert') {   // click, type or read: the element the instruction names
    const red = ({bounds: [x, y, width, height]}) => {
      const at = (Math.round(y + height / 2) * picture.width + Math.round(x + width / 2)) * 4;
      return picture.data[at] > 150 && picture.data[at + 1] < 100;
    };
    const target = words.includes('red') ? elements.find(element => element.clickable && red(element))
      : evidence.mode === 'type' ? elements.find(element => element.editable)
      : evidence.mode === 'read' ? elements.find(element => !element.clickable && !element.editable)
      : elements.find(element => element.clickable && said(element.name));
    return reply(target ? {...envelope, kind: 'action', op: 'click', targetRef: target.ref} : {...envelope, kind: 'action', op: 'uncertain'});
  }
  // `at least N items`: the store's product cards, counted by their prices.
  const least = Number(instruction.match(/at least (\d+) items/i)?.[1]);
  if (least) return reply({...envelope, kind: 'assertion', outcome: elements.filter(element => /\$\d/.test(element.name ?? '')).length >= least ? 'pass' : 'fail'});
  // A sentence about the page's words passes when a text element shows one of them.
  if (!instruction.match(/picture|photo|cover|image|lake/i))
    return reply({...envelope, kind: 'assertion', outcome: elements.some(element => !element.clickable && said(element.name)) ? 'pass' : 'fail'});
  const {data} = picture;
  let pass;
  if (model === 'tiles') pass = data[0] === 255 && data[1] < 100;
  else if (model === 'lake') {
    let blue = 0;
    for (let i = 0; i < data.length; i += 4) if (data[i + 2] > data[i] + 25 && data[i + 2] > data[i + 1] + 5) blue++;
    pass = blue * 33 > data.length / 4;
  }
  else {
    let green = 0;
    for (let i = 0; i < data.length; i += 4)
      if (data[i] < 12 && data[i + 1] > 42 && data[i + 1] < 56 && data[i + 2] > 38 && data[i + 2] < 52) green++;
    pass = green > 2000;
  }
  reply({...envelope, kind: 'assertion', outcome: pass ? 'pass' : 'fail'});
}).listen(Number(process.env.PORT ?? 41417), '127.0.0.1');
