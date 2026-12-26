import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { securityHeaders } from '../server/headers.mjs';
import { SITE } from '../server/contact.mjs';
import { verifyDistribution } from './check-dist.mjs';

const target = process.argv[2] ?? 'production';
if (!['bootstrap', 'production'].includes(target)) throw new Error('Unknown target');
const preview = target === 'bootstrap';
const origin = preview ? 'https://kikyono-violets.globalbunny.workers.dev' : SITE;
const root = fileURLToPath(new URL('../dist/', import.meta.url));
await verifyDistribution(root);

const get = (url, headers = {}) => fetch(url, {
  signal: AbortSignal.timeout(30_000), redirect: 'manual', headers,
});

async function checkFile(path) {
  // Cloudflare can vary HTML by browser navigation headers, including automatic analytics.
  const res = path === 'index.html'
    ? await get(origin + '/', { Accept: 'text/html,application/xhtml+xml', 'Sec-Fetch-Dest': 'document' })
    : await get(origin + '/' + path);
  assert.equal(res.status, 200, path);
  for (const [key, value] of Object.entries(securityHeaders)) assert.equal(res.headers.get(key), value, path + ' — ' + key);
  if (path === 'index.html') {
    assert.match(res.headers.get('cache-control') || '', /\bno-transform\b/);
    assert.equal(/noindex/i.test(res.headers.get('x-robots-tag') || ''), preview, 'Indexing policy');
  }
  if (/\.(?:css|js)$/.test(path)) assert.match(res.headers.get('cache-control'), /immutable/);
  assert.ok(Buffer.from(await res.arrayBuffer()).equals(readFileSync(join(root, path))), 'File differs: ' + path);
}

// Verify the entry point first. A previous hosting provider may still answer while DNS propagates.
await checkFile('index.html');
const files = readdirSync(root, { recursive: true, withFileTypes: true })
  .filter(file => file.isFile() && file.name !== 'index.html')
  .map(file => relative(root, join(file.parentPath, file.name)).split(sep).join('/'));
const count = files.length + 1;
await Promise.all(Array.from({ length: 4 }, async () => {
  while (files.length) await checkFile(files.pop());
}));

const audio = 'assets/sounds/yakyu-shoyouze.mp3';
const clip = await get(origin + '/' + audio, { Range: 'bytes=0-1' });
assert.equal(clip.status, 206);
assert.ok(Buffer.from(await clip.arrayBuffer()).equals(readFileSync(join(root, audio)).subarray(0, 2)));

// No contact data is submitted, even on the live domain.
const getForm = await get(origin + '/api/contact');
assert.equal(getForm.status, 405);
assert.equal(getForm.headers.get('allow'), 'POST');
assert.match(getForm.headers.get('cache-control'), /no-store/);
assert.deepEqual(await getForm.json(), { success: false });
if (!preview) {
  for (const [url, status, location] of [
    ['http://kikyono-violets.xyz/?from=http', 301, SITE + '/?from=http'],
    ['http://www.kikyono-violets.xyz/?from=www', 307, SITE + '/?from=www'],
    ['https://www.kikyono-violets.xyz/robots.txt?from=www', 307, SITE + '/robots.txt?from=www'],
  ]) {
    const redirect = await get(url);
    assert.equal(redirect.status, status, url);
    assert.equal(redirect.headers.get('location'), location, url);
    await redirect.body?.cancel();
  }
}
console.log('Verified ' + count + ' files, response headers, audio ranges and contact endpoint on ' + origin);
