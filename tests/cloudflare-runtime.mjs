import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';
import { readBuildOutput } from '@cloudflare/build-output-utils';
import { Miniflare, Response as LocalResponse } from 'miniflare';
import { securityHeaders } from '../server/headers.mjs';
import { SITE } from '../server/contact.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const build = await readBuildOutput(root);
const { config, bundleDir, assetsDir } = build.workers.default;
const modules = {};
for (const [name, metadata] of Object.entries(config.manifest.modules)) {
  modules[name] = { ...metadata, contents: readFileSync(join(bundleDir, name), 'utf8') };
}
const worker = {
  ...config,
  assets: { ...config.assets, directory: assetsDir, hasUserWorker: true },
  manifest: { mainModule: config.manifest.mainModule, modulesRoot: bundleDir, modules },
  env: {
    ...config.env,
    CONTACT_RECIPIENT: { type: 'text', value: 'team@example.test' },
    CONTACT_SIGNING_KEY: { type: 'text', value: 'a'.repeat(64) },
  },
};

// Miniflare runs the bundled modules locally. Never use real addresses or remote email.
assert.equal(worker.env.EMAIL.type, 'send-email');
assert.ok(!worker.env.EMAIL.dev?.remote);
const monitorBuild = (await readBuildOutput(join(root, 'monitor'))).workers.default;
const monitorModules = {};
for (const [name, info] of Object.entries(monitorBuild.config.manifest.modules)) {
  monitorModules[name] = { ...info, contents: readFileSync(join(monitorBuild.bundleDir, name), 'utf8') };
}
const monitor = {
  ...monitorBuild.config,
  manifest: { mainModule: 'worker.mjs', modulesRoot: monitorBuild.bundleDir, modules: monitorModules },
  env: {
    ...monitorBuild.config.env,
    ALERT_RECIPIENT: { type: 'text', value: 'watch@example.test' },
  },
};
assert.equal(monitor.env.EMAIL.type, 'send-email');
assert.ok(!monitor.env.EMAIL.dev?.remote);
const local = config => new Miniflare({
  cf: false, host: '127.0.0.1', workers: [{ config }, { config: monitor }],
});
const mf = local(worker);
after(() => mf.dispose());

test('deployment only enables the intended hostnames, secrets and asset routing', () => {
  const { mode } = build.rootConfig.buildContext;
  assert.ok(['production', 'bootstrap'].includes(mode));
  assert.equal(config.workersDev, mode === 'bootstrap');
  assert.equal(config.previewUrls, false);
  assert.deepEqual(config.triggers ?? [], mode === 'bootstrap' ? [] : [
    { type: 'fetch', pattern: 'kikyono-violets.xyz/*', zone: 'kikyono-violets.xyz' },
    { type: 'fetch', pattern: 'www.kikyono-violets.xyz/*', zone: 'kikyono-violets.xyz' },
  ]);
  assert.equal(config.env.ASSETS.type, 'assets');
  assert.equal(config.assets.notFoundHandling, 'none');
  assert.deepEqual(config.assets.runWorkerFirst, ['/api/*', '/assets/sounds/*']);
  assert.deepEqual(config.env.CONTACT_RECIPIENT, { type: 'secret' });
  assert.deepEqual(config.env.CONTACT_SIGNING_KEY, { type: 'secret' });
  assert.deepEqual(config.env.EMAIL.allowedSenderAddresses, ['contact@notify.kikyono-violets.xyz']);
});

test('HTML is revalidated and cannot be rewritten by a proxy', async () => {
  for (const path of ['/', '/?from=www']) {
    const page = await mf.dispatchFetch(SITE + path, { headers: { Accept: 'text/html' } });
    assert.equal(page.status, 200);
    const policy = page.headers.get('cache-control') || '';
    for (const directive of ['public', 'max-age=0', 'must-revalidate', 'no-transform']) {
      assert.ok(policy.split(',').map(s => s.trim()).includes(directive), directive);
    }
    assert.ok(Buffer.from(await page.arrayBuffer()).equals(readFileSync(join(root, 'dist', 'index.html'))));
  }
});

test('the uploaded distribution serves exact files and security headers', async () => {
  const assets = readdirSync(assetsDir, { recursive: true, withFileTypes: true }).filter(f => f.isFile() && f.name !== '_headers');
  assert.ok(assets.length > 0);
  for (const asset of assets) {
    const file = relative(assetsDir, join(asset.parentPath, asset.name)).split(sep).join('/');
    const path = file === 'index.html' ? '/' : '/' + file;
    const response = await mf.dispatchFetch(SITE + path);
    assert.equal(response.status, 200, path);
    for (const [key, value] of Object.entries(securityHeaders)) assert.equal(response.headers.get(key), value, key);
    if (/\.(js|css)$/.test(file)) assert.match(response.headers.get('cache-control'), /immutable/);
    const body = Buffer.from(await response.arrayBuffer());
    assert.ok(body.equals(readFileSync(join(root, 'dist', file))), path);
  }
});

test('the Worker redirects only to the canonical host and protects the API on previews', async () => {
  const alias = await mf.dispatchFetch('https://www.kikyono-violets.xyz/path?a=1', { redirect: 'manual' });
  assert.equal(alias.status, 307);
  assert.equal(alias.headers.get('location'), SITE + '/path?a=1');
  const page = await mf.dispatchFetch(SITE + '/');
  assert.equal(/noindex/.test(page.headers.get('x-robots-tag') || ''), config.workersDev);
  const forbidden = await mf.dispatchFetch('https://preview.example.test/api/contact', {
    method: 'POST', headers: { origin: 'https://preview.example.test' },
  });
  assert.equal(forbidden.status, 403);
  for (const path of ['/api', '/api/test', '/_headers', '/unknown', '/.env', '/worker.mjs', '/server/contact.mjs']) {
    assert.equal((await mf.dispatchFetch(SITE + path)).status, 404, path);
  }
  const get = await mf.dispatchFetch(SITE + '/api/contact');
  assert.equal(get.status, 405);
  assert.equal(get.headers.get('allow'), 'POST');
  assert.deepEqual(await get.json(), { success: false });
  assert.equal((await mf.dispatchFetch(SITE + '/', { method: 'POST' })).status, 405);
});

test('audio supports bounded, suffix, open-ended, stale and unsatisfiable byte ranges', async () => {
  const audio = '/assets/sounds/yakyu-shoyouze.mp3';
  const file = readFileSync(join(assetsDir, audio));
  for (const [range, from, to] of [
    ['bytes=0-1', 0, 2], ['bytes=-8', file.length - 8, file.length], ['bytes=512-', 512, file.length],
    ['bytes=128-999999', 128, file.length],
  ]) {
    const response = await mf.dispatchFetch(SITE + audio, { headers: { range } });
    assert.equal(response.status, 206, range);
    assert.equal(response.headers.get('content-range'), 'bytes ' + from + '-' + (to - 1) + '/' + file.length);
    assert.equal(Number(response.headers.get('content-length')), to - from);
    assert.ok(Buffer.from(await response.arrayBuffer()).equals(file.subarray(from, to)));
  }
  const invalid = await mf.dispatchFetch(SITE + audio, { headers: { range: 'bytes=' + file.length + '-' } });
  assert.equal(invalid.status, 416);
  assert.equal(invalid.headers.get('content-range'), 'bytes */' + file.length);
  const stale = await mf.dispatchFetch(SITE + audio, { headers: { range: 'bytes=0-1', 'if-range': '"old"' } });
  assert.equal(stale.status, 200);
  assert.ok(Buffer.from(await stale.arrayBuffer()).equals(file));
});

test('concurrent submissions are delivered exactly once by the local email simulator', async () => {
  const submit = () => mf.dispatchFetch(SITE + '/api/contact', {
    method: 'POST',
    headers: { origin: SITE, 'content-type': 'application/json' },
    body: JSON.stringify({
      guardianName: 'Local Test', email: 'parent@example.test', inquiryType: '体験希望',
      grade: '3年生', consent: '同意済み',
    }),
  });
  const responses = await Promise.all([submit(), submit(), submit()]);
  assert.deepEqual(responses.map(response => response.status).sort(), [200, 429, 429]);
  const receipt = await responses.find(response => response.status === 200).json();
  assert.equal(receipt.success, true);
  assert.match(receipt.requestId, /^violets-[a-f0-9-]{36}$/);
});

// Inject a test-only entrypoint in memory to age the ledger without waiting 24 hours.
// The deployed bundle contains neither these RPCs nor the test addresses.
test('SQLite quotas are independent per inbox, purge digests and expire daily timestamps', async t => {
  const entry = `
    import { ContactQuota as Quota } from './worker.mjs';
    export class ContactQuota extends Quota {
      async age(ms) {
        this.ctx.storage.sql.exec('UPDATE slots SET created = created - ?', ms);
        // Simulate the platform consuming its scheduled alarm before running the handler.
        await this.ctx.storage.deleteAlarm();
        await this.alarm();
        const row = this.ctx.storage.sql.exec('SELECT COUNT(*) AS total, COUNT(client) + COUNT(sender) + COUNT(fingerprint) AS digests FROM slots').one();
        return { ...row, scheduled: (await this.ctx.storage.getAlarm()) !== null };
      }
    }
    export default {
      async fetch(request, env, ctx) {
        const { name, keys, ms } = await request.json();
        const stub = ctx.exports.ContactQuota.getByName(name);
        return Response.json(keys ? await stub.reserve(keys) : await stub.age(ms));
      }
    };
  `;
  const ledger = local({
    ...worker,
    manifest: { ...worker.manifest, mainModule: 'test.mjs', modules: {
      ...modules, 'test.mjs': { type: 'esm', contents: entry },
    } },
  });
  t.after(() => ledger.dispose());
  const rpc = async data => {
    const result = await ledger.dispatchFetch(SITE + '/api/quota-test', { method: 'POST', body: JSON.stringify(data) });
    assert.equal(result.status, 200);
    return result.json();
  };
  const digest = n => n.toString(16).padStart(64, '0');
  const reserve = (name, n, client = n, sender = n) => rpc({
    name, keys: { client: digest(client), sender: digest(sender), fingerprint: digest(n) },
  });
  for (let i = 0; i < 6; i++) {
    assert.equal(await reserve('client', i, 1), i < 5);
    assert.equal(await reserve('sender', i, i, 2), i < 3);
  }
  for (let batch = 0; batch < 5; batch++) {
    for (let i = 0; i < 10; i++) assert.equal(await reserve('daily', i), true);
    assert.equal(await reserve('daily', 10), false);
    const stats = await rpc({ name: 'daily', ms: 600_001 });
    assert.deepEqual(stats, { total: (batch + 1) * 10, digests: 0, scheduled: true });
  }
  assert.equal(await reserve('daily', 11), false);
  assert.equal(await reserve('other', 11), true);
  const expired = await rpc({ name: 'daily', ms: 86_400_001 });
  assert.deepEqual(expired, { total: 0, digests: 0, scheduled: false });
  assert.equal(await reserve('daily', 11), true);
});

test('only a private service receives contact outcomes; monitoring has one schedule and no public route', () => {
  assert.equal(monitor.name, 'kikyono-violets-monitor');
  assert.equal(monitor.workersDev, false);
  assert.equal(monitor.previewUrls, false);
  assert.deepEqual(monitor.triggers, [{ type: 'scheduled', schedule: '* * * * *' }]);
  assert.deepEqual(monitor.compatibilityFlags, ['global_fetch_strictly_public']);
  assert.deepEqual(monitorBuild.config.env.ALERT_RECIPIENT, { type: 'secret' });
  assert.deepEqual(monitor.env.EMAIL.allowedSenderAddresses, ['monitor@notify.kikyono-violets.xyz']);
  if (build.rootConfig.buildContext.mode === 'production') {
    assert.deepEqual(config.env.MONITOR, { type: 'worker', worker: monitor.name, exportName: 'ContactEvents' });
  } else assert.equal(config.env.MONITOR, undefined);
});

// Run the deployed code in workerd with the local email simulator. The harness
// and its state-reading methods exist in memory only, never in either bundle.
test('real private RPC, scheduled handler and SQLite cooperate across concurrent calls', async t => {
  const entry = `
    import monitor, { MonitorLedger as Ledger } from './worker.mjs';
    export { ContactEvents } from './worker.mjs';
    export class MonitorLedger extends Ledger {
      inspect() { return this.ctx.storage.kv.get('status') ?? null; }
    }
    export default {
      async fetch(req, env, ctx) {
        const stub = ctx.exports.MonitorLedger.getByName('production');
        const { time, action } = await req.json();
        if (action === 'tick') await monitor.scheduled({ scheduledTime: time }, env, ctx);
        if (action === 'failure') await stub.contact('failed');
        if (action === 'recovery') await stub.contact('sent');
        return Response.json(await stub.inspect());
      }
    };
  `;
  let probes = 0;
  const monitored = {
    ...monitor, manifest: { ...monitor.manifest, mainModule: 'test.mjs', modules: {
      ...monitorModules, 'test.mjs': { type: 'esm', contents: entry },
    } },
  };
  const simulation = new Miniflare({ cf: false, host: '127.0.0.1', workers: [
    { config: worker },
    { config: monitored, dev: { outboundService: { type: 'fetcher', handler: async request => {
      probes++;
      const url = new URL(request.url);
      if (url.hostname === 'cloudflare-dns.com') {
        assert.equal(url.searchParams.get('type'), 'NS');
        return LocalResponse.json({ Status: 0, Answer: ['jaziel', 'magnolia'].map(ns => ({
          name: 'kikyono-violets.xyz', type: 2, data: ns + '.ns.cloudflare.com.',
        })) });
      }
      if (url.protocol === 'http:') return LocalResponse.redirect(SITE + '/', 301);
      if (url.hostname.startsWith('www.')) return LocalResponse.redirect(SITE + url.pathname + url.search, 307);
      if (url.pathname === '/api/contact') {
        assert.equal(await request.text(), '{}');
        return LocalResponse.json({ success: false }, { status: 400, headers: { ...securityHeaders, 'Cache-Control': 'no-store' } });
      }
      const path = url.pathname === '/' ? '/index.html' : url.pathname;
      assert.ok(!path.includes('..'));
      return new LocalResponse(readFileSync(join(assetsDir, path)), { headers: { ...securityHeaders, 'Cache-Control': 'no-transform' } });
    } } } },
  ] });
  t.after(() => simulation.dispose());
  const watch = await simulation.getWorker(monitor.name);
  const call = async action => {
    const time = Math.floor(Date.now() / 86_400_000) * 86_400_000;
    const res = await watch.fetch('https://local.test/check', { method: 'POST', body: JSON.stringify({ time, action }) });
    assert.equal(res.status, 200);
    return res.json();
  };
  assert.equal(await call('inspect'), null);
  await Promise.all([call('tick'), call('tick')]);
  assert.equal(probes, 14);
  let state = await call('inspect');
  assert.equal(state.sequence, 1);
  assert.deepEqual(state.open, {});
  assert.deepEqual(state.pending, []);
  await Promise.all([call('failure'), call('failure')]);
  state = await call('inspect');
  assert.equal(state.sequence, 2);
  assert.equal(state.totals.failures, 2);
  assert.deepEqual(Object.keys(state.open), ['delivery']);
  assert.deepEqual(state.pending, []);
  if (config.env.MONITOR) {
    const site = await simulation.getWorker(worker.name);
    const response = await site.fetch(SITE + '/api/contact', {
      method: 'POST', headers: { origin: SITE, 'content-type': 'application/json' },
      body: JSON.stringify({ guardianName: 'Local', email: 'local@example.test', inquiryType: '見学希望',
        grade: '1年生', consent: '同意済み' }),
    });
    assert.equal(response.status, 200);
    for (let i = 0; i < 20; i++) {
      state = await call('inspect');
      if (state.sequence === 3 && !state.pending.length) break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  } else state = await call('recovery');
  assert.equal(state.sequence, 3);
  assert.deepEqual(state.pending, []);
  assert.deepEqual(state.open, {});
  assert.ok(!JSON.stringify(state).includes('example.test'));
});
