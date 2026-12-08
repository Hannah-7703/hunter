import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';

// Deliberately separate from Next/public: no production route or application API.
const files = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/probe.js', ['probe.js', 'text/javascript; charset=utf-8']],
  ['/policy.mjs', ['policy.mjs', 'text/javascript; charset=utf-8']],
]);
const server = createServer(async (request, response) => {
  const entry = files.get(request.url);
  if (request.method !== 'GET' || !entry) {
    response.writeHead(404).end();
    return;
  }
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'none'; object-src 'none'; frame-ancestors 'none'");
  try {
    const body = await readFile(new URL(entry[0], import.meta.url));
    response.writeHead(200, { 'Content-Type': entry[1] }).end(body);
  } catch {
    response.writeHead(500).end('G0_ASSET_UNAVAILABLE');
  }
});
server.listen(4317, '127.0.0.1', () => console.log('G0 probe: http://127.0.0.1:4317 (Ctrl+C to stop)'));
