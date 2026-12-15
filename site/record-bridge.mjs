// A disposable loopback bridge worker for recording the remote-* clips: the same /info, /upload, /command and /file
// contract as docs/remote.md, serving one folder on this machine. Usage: node record-bridge.mjs <root> [port]
import { createServer } from 'node:http';
import { spawn, exec } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, sep, dirname } from 'node:path';

const root = resolve(process.argv[2]), port = Number(process.argv[3] ?? 8000);
const env = { ...process.env, PATH: [process.env.RECORD_EXTRA_PATH, process.env.PATH].filter(Boolean).join(':') };
if (process.env.MINIPERF_JMETER_PATH) env.PATH = dirname(process.env.MINIPERF_JMETER_PATH) + ':' + env.PATH;
await mkdir(root, { recursive: true });
const inside = path => {
  const file = resolve(path);
  if (file !== root && !file.startsWith(root + sep)) throw new Error('outside the worker folder');
  return file;
};

createServer(async (req, res) => {
  const answer = (body, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
  try {
    const url = new URL(req.url, 'http://127.0.0.1');
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks);
    if (url.pathname === '/info') return answer({ rootPath: root, os: 'linux' });
    if (url.pathname === '/upload') {
      const form = await new Request('http://127.0.0.1/upload', { method: 'POST', headers: { 'content-type': req.headers['content-type'] }, body: raw }).formData();
      const target = inside(url.searchParams.get('path'));
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, Buffer.from(await form.get('file').arrayBuffer()));
      return answer({ ok: true });
    }
    if (url.pathname === '/command') {
      const { command, waitForCompletion, workingDir } = JSON.parse(raw);
      const cwd = workingDir ? inside(workingDir) : root;
      if (waitForCompletion) {
        return exec(command, { cwd, env }, (error, stdout, stderr) => answer({ output: stdout + stderr, exitCode: error ? (error.code ?? 1) : 0 }));
      }
      const child = spawn('sh', ['-c', command], { cwd, env, stdio: 'ignore', detached: true });
      child.unref();
      return answer({ pid: child.pid });
    }
    if (url.pathname === '/file') {
      const data = await readFile(inside(url.searchParams.get('path'))).catch(error => error.code === 'ENOENT' ? null : Promise.reject(error));
      if (!data) return answer({}, 404);
      const offset = Number(url.searchParams.get('offset')), limit = Number(url.searchParams.get('limit') ?? 65536);
      return answer({ chunk: data.subarray(offset, offset + limit).toString('base64') });
    }
    answer({}, 404);
  } catch (error) { answer({ error: error.message }, 500); }
}).listen(port, '127.0.0.1', () => console.log(`bridge ready at http://127.0.0.1:${port}/ serving ${root}`));
