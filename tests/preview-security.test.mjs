import assert from 'node:assert/strict';
import { request } from 'node:http';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import test from 'node:test';
import { securityHeaders as headers } from '../server/headers.mjs';
import { createPreviewServer } from '../scripts/static-server.mjs';
import { checkImageMetadata } from '../scripts/check-dist.mjs';

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');

test('production policy is restrictive and shared with the preview server', () => {
  const csp = headers['Content-Security-Policy'].split('; ');
  for (const directive of [
    "default-src 'none'", "base-uri 'none'", "script-src 'self'", "style-src 'self'", "object-src 'none'",
    "frame-ancestors 'none'", "form-action 'none'", "connect-src 'self'", "require-trusted-types-for 'script'",
  ]) assert.ok(csp.includes(directive), directive);
  assert.doesNotMatch(csp.join('; '), /unsafe-|\*|data:|blob:/);
  assert.equal(headers['X-Frame-Options'], 'DENY');
  assert.equal(headers['X-Content-Type-Options'], 'nosniff');
  assert.equal(headers['Referrer-Policy'], 'no-referrer');
  assert.match(headers['Strict-Transport-Security'], /max-age=31536000/);
  assert.match(headers['Permissions-Policy'], /camera=\(\)/);
  assert.match(headers['Permissions-Policy'], /geolocation=\(\)/);
});

test('Angular does not expose the mail service or trust dynamic iframe URLs', () => {
  const html = read('src/components/footer/footer.component.html');
  const ts = read('src/components/footer/footer.component.ts');
  const index = read('index.html');
  assert.doesNotMatch(html + ts + index, /@gmail\.com|script\.google\.com|bypassSecurityTrust|gas-submit-frame|CONTACT_SIGNING_KEY/);
  assert.match(html, /@if \(showMap\(\)\)[\s\S]+<iframe[\s\S]+referrerpolicy="no-referrer"/);
  assert.match(html, /rel="noopener noreferrer"/);
  assert.match(html, /name="consent"[^>]*required/);
  assert.match(ts, /fetch\('\/api\/contact'/);
  assert.doesNotMatch(index, /<style\b|<script(?! type="application\/ld\+json")/);
  const build = JSON.parse(read('angular.json')).projects.app.architect.build;
  assert.equal(build.configurations.production.subresourceIntegrity, true);
  assert.equal(build.configurations.production.sourceMap, false);
  assert.equal(build.configurations.production.optimization.styles.inlineCritical, false);
  assert.ok(build.options.assets.every(entry => !entry.glob.includes('**')));
});

test('the preview handles bad paths and methods without leaking files or crashing', async t => {
  const server = createPreviewServer(fileURLToPath(new URL('../assets', import.meta.url)));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const port = server.address().port;

  function visit(path, method = 'GET', host = '127.0.0.1') {
    return new Promise((resolve, reject) => {
      const req = request({ hostname: '127.0.0.1', port, path, method, headers: { host } }, res => {
        let bytes = 0;
        res.on('data', data => { bytes += data.length; });
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, bytes }));
      });
      req.on('error', reject);
      req.end();
    });
  }
  for (const [path, status] of [
    ['/missing.png', 404], ['/%', 400], ['/images/README.md', 404], ['/.env', 404],
    ['/../index.html', 404], ['/images/%2e%2e/%2e%2e/index.html', 404],
    ['/images%5c..%5cindex.html', 404], ['/file%00.html', 404],
  ]) {
    const result = await visit(path);
    assert.equal(result.status, status, path);
    assert.equal(result.bytes, 0);
    assert.equal(result.headers['x-content-type-options'], 'nosniff');
  }
  const asset = '/images/baseball-icon.svg';
  assert.equal((await visit(asset, 'GET', 'other.example')).status, 403);
  assert.equal((await visit(asset, 'POST')).status, 405);
  const get = await visit(asset + '?v=1');
  assert.equal(get.status, 200);
  assert.equal(get.headers['content-type'], 'image/svg+xml');
  assert.match(get.headers['content-security-policy'], /frame-ancestors 'none'/);
  assert.ok(get.bytes > 0);
  const head = await visit(asset, 'HEAD');
  assert.equal(head.status, 200);
  assert.equal(Number(head.headers['content-length']), get.bytes);
  assert.equal(head.bytes, 0);
});

test('publication rejects photo metadata without logging any private tags', () => {
  const name = 'assets/images/team-photo.webp';
  assert.doesNotThrow(() => checkImageMetadata(name, { format: 'webp', width: 100, height: 50, comments: [] }));
  for (const key of ['exif', 'xmp', 'iptc', 'tifftagPhotoshop', 'comments']) {
    const entry = key === 'comments' ? [{ keyword: 'Author', text: 'private-marker' }] : Buffer.from('private-marker');
    assert.throws(() => checkImageMetadata(name, { [key]: entry }), error => {
      assert.ok(error.message.includes(name));
      assert.doesNotMatch(error.message, /private-marker/);
      return true;
    });
  }
});
