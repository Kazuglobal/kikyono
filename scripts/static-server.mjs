import { createServer } from 'node:http';
import { realpathSync } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pipeline } from 'node:stream/promises';

import { securityHeaders as headers } from '../server/headers.mjs';
const types = new Map(Object.entries({
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.xml': 'application/xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.mp3': 'audio/mpeg',
}));

function fail(response, status) {
  response.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
  response.end();
}

export function createPreviewServer(directory) {
  const root = realpathSync(directory);
  return createServer(async (request, response) => {
    for (const [key, value] of Object.entries(headers)) response.setHeader(key, value);
    response.setHeader('Cache-Control', 'no-store');
    if (!/^(?:127\.0\.0\.1|localhost)(?::\d+)?$/i.test(request.headers.host || '')) {
      return fail(response, 403);
    }
    if (!['GET', 'HEAD'].includes(request.method)) {
      response.setHeader('Allow', 'GET, HEAD');
      return fail(response, 405);
    }
    let path;
    try {
      path = decodeURIComponent(request.url.split('?')[0]);
    } catch {
      return fail(response, 400);
    }
    if (path === '/') path = '/index.html';
    const type = types.get(extname(path).toLowerCase());
    if (!type || !/^\/(?:[a-z0-9_-]+\/)*[a-z0-9_-][a-z0-9_.-]*$/i.test(path)) {
      return fail(response, 404);
    }

    let handle;
    try {
      const file = await realpath(resolve(root, path.slice(1)));
      const inside = relative(root, file);
      if (isAbsolute(inside) || inside === '..' || inside.startsWith('..' + sep)) return fail(response, 404);
      handle = await open(file, 'r');
      const stat = await handle.stat();
      if (!stat.isFile()) return fail(response, 404);
      response.writeHead(200, { 'Content-Type': type, 'Content-Length': stat.size });
      if (request.method === 'HEAD') return response.end();
      await pipeline(handle.createReadStream({ autoClose: false }), response);
    } catch {
      if (!response.headersSent) fail(response, 404);
      else response.destroy();
    } finally {
      await handle?.close().catch(() => {});
    }
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.argv[3] || 3000);
  const server = createPreviewServer(process.argv[2] || 'dist');
  server.listen(port, '127.0.0.1', () => {
    console.log('Static preview at http://127.0.0.1:' + server.address().port + '/');
  });
}
