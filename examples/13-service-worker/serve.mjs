// Static server plus a "real backend" for /api/*, so an unmocked request shows
// real data and a mocked one is unmistakably different.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };

createServer(async (req, res) => {
  const path = req.url.split('?')[0];

  if (path === '/api/todos') {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify([{ id: 100, title: 'REAL BACKEND: from the server', done: false }]));
  }
  if (path === '/api/projects') {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify([{ id: 200, name: 'REAL BACKEND: Site Z' }]));
  }

  const file = path === '/' ? 'index.html' : path.slice(1);
  try {
    const body = await readFile(join(here, 'dist', file));
    const ext = file.slice(file.lastIndexOf('.'));
    res.writeHead(200, {
      'content-type': types[ext] ?? 'application/octet-stream',
      'cache-control': 'no-store',
      // A worker served from the root controls the whole origin.
      'service-worker-allowed': '/',
    });
    res.end(body);
  } catch {
    res.writeHead(404).end('not found');
  }
}).listen(5180, () => console.log('demo on http://localhost:5180'));
