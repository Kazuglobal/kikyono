import assert from 'node:assert/strict';
import test from 'node:test';
import { verifyZone } from '../scripts/verify-zone.mjs';

const site = 'kikyono-violets.xyz';
const fixture = () => ({
  'zones list': [{ name: site, status: 'active', paused: false }],
  'dns records list': [
    ...[site, 'www.' + site].map(name => ({ name, type: 'AAAA', content: '100::', proxied: true })),
    { name: '_dmarc.notify.' + site, type: 'TXT', content: '"v=DMARC1; p=reject;"' },
  ],
  'ssl certificate-packs list': [{ status: 'active', hosts: [site, '*.' + site] }],
  'zones settings get ssl': { value: 'strict' },
  'zones settings get min_tls_version': { value: '1.2' },
  'zones settings get tls_1_3': { value: 'on' },
  'zones settings get always_use_https': { value: 'on' },
  'rulesets entrypoint get http_request_dynamic_redirect': { rules: [{
    enabled: true, ref: 'canonical_www_kikyono', action: 'redirect',
    expression: '(http.host eq "www.kikyono-violets.xyz" and http.request.method in {"GET" "HEAD"})',
    action_parameters: { from_value: { status_code: 307, preserve_query_string: true,
      target_url: { expression: 'concat("https://kikyono-violets.xyz", http.request.uri.path)' } } },
  }] },
  'rulesets entrypoint get http_ratelimit': { rules: [{
    enabled: true, ref: 'limit_contact_kikyono', action: 'block',
    expression: '(http.request.uri.path eq "/api/contact")',
    ratelimit: { characteristics: ['cf.colo.id', 'ip.src'], period: 10, requests_per_period: 10, mitigation_timeout: 10 },
  }] },
  'email-sending subdomains list': [{ name: 'notify.' + site, id: 'sample', enabled: true }],
  'email-sending subdomains dns status sample': { status: 'ready', errors: [] },
  'workers secrets list': [{ name: 'CONTACT_RECIPIENT' }, { name: 'CONTACT_SIGNING_KEY' }],
});

test('zone readback is scoped to this project and fails on changes to its protections', () => {
  const run = data => verifyZone((...args) => {
    const suffix = args.splice(-2);
    const cmd = args.join(' ');
    const expected = cmd === 'zones list' ? ['--name', site] :
      cmd === 'workers secrets list' ? ['--worker', 'kikyono-violets'] : ['--zone', site];
    assert.deepEqual(suffix, expected);
    assert.ok(Object.hasOwn(data, cmd), 'Unexpected command: ' + cmd);
    return data[cmd];
  });
  run(fixture());
  for (const alter of [
    d => { d['dns records list'][0].proxied = false; },
    d => d['dns records list'].push({ type: 'CNAME', content: 'cname.vercel-dns-017.com' }),
    d => { d['zones settings get ssl'].value = 'flexible'; },
    d => { d['ssl certificate-packs list'][0].status = 'expired'; },
    d => { d['rulesets entrypoint get http_request_dynamic_redirect'].rules[0].enabled = false; },
    d => { d['rulesets entrypoint get http_ratelimit'].rules[0].expression = 'true'; },
    d => { d['email-sending subdomains dns status sample'].status = 'pending'; },
    d => { d['dns records list'][2].content = '"v=DMARC1; p=none;"'; },
    d => d['workers secrets list'].pop(),
  ]) {
    const data = fixture();
    alter(data);
    assert.throws(() => run(data), /Cloudflare check failed/);
  }
});
