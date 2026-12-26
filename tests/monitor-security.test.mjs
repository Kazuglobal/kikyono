import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { scan } from '../monitor/checks.mjs';
import { securityHeaders as headers } from '../server/headers.mjs';
import { SITE } from '../server/contact.mjs';
import { verifyRuntime } from '../scripts/verify-monitor.mjs';

const item = path => ({ path, size: 4, hash: createHash('sha256').update('good').digest('hex') });
const release = { headers, home: item('/'), critical: [item('/main.js')], other: [item('/photo.png')] };
const noDelay = async () => {};
const answer = {
  NS: ['magnolia.ns.cloudflare.com.', 'jaziel.ns.cloudflare.com.'],
  MX: [3, 2, 1].map(i => i + ' route' + i + '.mx.cloudflare.net.'),
  TXT: ['"v=spf1 include:_spf.mx.cloudflare.net ~all"'],
};
function healthy(url, options) {
  const { hostname, pathname, search, searchParams } = new URL(url);
  if (hostname === 'cloudflare-dns.com') {
    const name = searchParams.get('name');
    const type = searchParams.get('type');
    let records = answer[type];
    if (name.includes('._domainkey.')) records = ['"v=DKIM1; h=sha256; k=rsa; p=' + 'a'.repeat(70) + '" "' + 'b'.repeat(65) + '=="'];
    if (name.startsWith('_dmarc.')) records = ['"v=DMARC1; p=reject;"'];
    return Response.json({ Status: 0, Answer: records.map(data => ({ name: name + '.', type: { NS: 2, TXT: 16, MX: 15 }[type], data })) });
  }
  if (hostname.startsWith('www.')) return Response.redirect(SITE + pathname + search, 307);
  if (url.startsWith('http:')) return Response.redirect(SITE + '/', 301);
  if (pathname === '/api/contact') {
    return Response.json({ success: false }, { status: 400, headers: { ...headers, 'Cache-Control': 'private, no-store' } });
  }
  return new Response('good', { headers: { ...headers, 'Cache-Control': 'public, no-transform' } });
}

test('fixed destinations only; all DNS checks rotate, probes never follow redirects or submit form data', async () => {
  const urls = [];
  for (let i = 0; i < 5; i++) {
    const results = await scan(i * 60_000, release, async (url, options) => {
      urls.push({ url, options });
      return healthy(url, options);
    }, noDelay);
    assert.ok(Object.values(results).every(Boolean), JSON.stringify(results));
    assert.equal(results[['ns', 'spf', 'dkim', 'dmarc', 'mx'][i]], true);
  }
  assert.equal(urls.length, 35);
  for (const { url, options } of urls) {
    assert.ok(['kikyono-violets.xyz', 'www.kikyono-violets.xyz', 'cloudflare-dns.com'].includes(new URL(url).hostname));
    assert.equal(options.redirect, 'manual');
    assert.ok(options.signal);
    if (url.endsWith('/api/contact')) {
      assert.equal(options.method, 'POST');
      assert.equal(options.headers.Origin, SITE);
      assert.equal(options.body, '{}');
    } else assert.equal(options.body, undefined);
  }
});

test('detects same-length content swaps, missing headers, unsafe API, DNS omissions and incorrect redirects', async () => {
  const result = await scan(0, release, async (url, options) => {
    if (url === SITE + '/') return new Response('evil');
    if (url.startsWith('http:')) return Response.redirect('https://other.example/', 301);
    if (url.endsWith('/main.js')) return new Response('swap', { headers });
    if (url.endsWith('/api/contact')) return Response.json({ success: true });
    if (url.includes('dns-query')) return Response.json({ Status: 3 });
    return healthy(url, options);
  }, noDelay);
  assert.deepEqual(result, { site: true, headers: false, html: false, api: false, https: false, www: true,
    ns: false, 'file:/main.js': false, 'file:/photo.png': true });
});

test('rechecks a transient network failure once; a full outage does not create per-asset alerts', async () => {
  let attempts = 0;
  const recovered = await scan(0, release, async (url, options) => {
    if (url === SITE + '/' && ++attempts === 1) throw Error('temporary');
    return healthy(url, options);
  }, noDelay);
  assert.equal(recovered.site, true);
  assert.equal(attempts, 2);
  const outage = await scan(0, release, async () => { throw Error('untrusted input'); }, noDelay);
  assert.deepEqual(outage, { site: false, api: false, https: false, www: false, ns: false });
});

test('operator verification rejects stale, partial, observe-only and unhealthy records', () => {
  const time = Date.now();
  const records = ['ns', 'dkim', 'dmarc', 'mx', 'spf'].map((key, i) => ({
    $workers: { scriptName: 'kikyono-violets-monitor' },
    source: { time: time - i * 60_000, observe: false, message: 'monitor-check', open: 0, pending: 0,
      checks: ['site', 'headers', 'html', 'api', 'https', 'www', key] },
  }));
  assert.equal(verifyRuntime(records, time), new Date(time).toISOString());
  assert.throws(() => verifyRuntime(records, time + 200_000), /heartbeat/);
  assert.throws(() => verifyRuntime(records.slice(1), time), /recent cycle/);
  assert.throws(() => verifyRuntime(records, time, true), /heartbeat/);
  records[0].source.pending = 1;
  assert.throws(() => verifyRuntime(records, time), /pending/);
  records[0].source.pending = 0;
  records[0].source.open = 1;
  assert.throws(() => verifyRuntime(records, time), /incidents/);
});

test('rejects oversized replies without following them or consuming an unbounded stream', async () => {
  let cancelled = 0;
  const results = await scan(0, release, (url, options) => {
    if (url !== SITE + '/') return healthy(url, options);
    return new Response(new ReadableStream({
      pull(controller) { controller.enqueue(new Uint8Array(64)); },
      cancel() { cancelled++; },
    }), { headers: { ...headers, 'Cache-Control': 'no-transform' } });
  }, noDelay);
  assert.equal(results.html, false);
  assert.equal(results.site, true);
  assert.equal(cancelled, 2);
});
