// Loopback chat-completions fixture for the recorder: serves the library page and answers the visual checks.
// `forest` passes when the cover's evergreen ink is visible; `tiles` passes for the red synthetic tile only;
// `lake` passes when at least 3% of the screenshot is lake blue. PORT overrides 41417.
import {createServer} from 'node:http';
import {PNG} from 'pngjs';
import {libraryRequest} from '../examples/api/journey/server.mjs';

createServer(async (req, res) => {
  if (req.url !== '/v1/chat/completions') return libraryRequest(req, res);
  let body = '';
  for await (const part of req) body += part;
  const {messages, model} = JSON.parse(body);
  const [text, image] = messages.at(-1).content;
  const {evidence} = JSON.parse(text.text);
  const {data} = PNG.sync.read(Buffer.from(image.image_url.url.split(',')[1], 'base64'));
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
  const decision = {schemaVersion: 2, kind: 'assertion', observationId: evidence.observationId, outcome: pass ? 'pass' : 'fail'};
  res.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify({choices: [{message: {content: JSON.stringify({decision})}}]}));
}).listen(Number(process.env.PORT ?? 41417), '127.0.0.1');
