// Operator-only readback. Never print Cloudflare responses, account IDs, keys or TXT values.
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { SITE } from '../server/contact.mjs';

const domain = new URL(SITE).hostname;
const sender = 'notify.' + domain;
const cli = fileURLToPath(new URL('./bin/cf', import.meta.resolve('cf/package.json')));
const root = fileURLToPath(new URL('../', import.meta.url));

function read(...args) {
  try {
    const output = execFileSync(process.execPath, [cli, ...args], {
      cwd: root, encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'pipe'],
    });
    return JSON.parse(output);
  } catch {
    throw Error('Cloudflare read failed for ' + args.slice(0, 2).join(' ') + '. Check login and account permissions.');
  }
}

function requireSetting(ok, name) {
  if (!ok) throw Error('Cloudflare check failed: ' + name);
}

export function verifyZone(get = read) {
  const query = (...args) => get(...args, '--zone', domain);
  const zones = get('zones', 'list', '--name', domain);
  const zone = zones.find(z => z.name === domain);
  requireSetting(zone?.status === 'active' && !zone.paused, 'zone status');

  const dns = query('dns', 'records', 'list');
  for (const host of [domain, 'www.' + domain]) {
    const [record, ...others] = dns.filter(r => r.name === host && ['AAAA', 'A', 'CNAME'].includes(r.type));
    requireSetting(record?.type === 'AAAA' && record.proxied && record.content === '100::' && !others.length, host);
  }
  requireSetting(!dns.some(r => r.type === 'CNAME' && /(?:^|\.)vercel-dns(?:-\d+)?\.com\.?$/i.test(r.content)), 'old CNAME');
  const certificates = query('ssl', 'certificate-packs', 'list');
  requireSetting(certificates.some(c => c.status === 'active' && c.hosts.includes(domain)
    && (c.hosts.includes('*.' + domain) || c.hosts.includes('www.' + domain))), 'HTTPS certificates');
  for (const [setting, expected] of Object.entries({
    ssl: 'strict', min_tls_version: '1.2', tls_1_3: 'on', always_use_https: 'on',
  })) {
    requireSetting(query('zones', 'settings', 'get', setting).value === expected, setting);
  }

  const rule = (phase, ref) => query('rulesets', 'entrypoint', 'get', phase).rules.find(r => r.enabled && r.ref === ref);
  const redirect = rule('http_request_dynamic_redirect', 'canonical_www_kikyono');
  const target = redirect?.action_parameters?.from_value;
  requireSetting(redirect?.action === 'redirect' && redirect.expression ===
    '(http.host eq "www.' + domain + '" and http.request.method in {"GET" "HEAD"})'
    && target?.status_code === 307 && target.preserve_query_string
    && target.target_url?.expression === 'concat("' + SITE + '", http.request.uri.path)', 'canonical redirect');

  const limit = rule('http_ratelimit', 'limit_contact_kikyono');
  const burst = limit?.ratelimit;
  requireSetting(limit?.action === 'block' && limit.expression === '(http.request.uri.path eq "/api/contact")'
    && burst?.characteristics?.includes('ip.src') && burst.period === 10 && burst.requests_per_period === 10
    && burst.mitigation_timeout === 10, 'contact rate limit');

  const account = query('email-sending', 'subdomains', 'list').find(s => s.name === sender);
  requireSetting(account?.enabled && account.id, 'email sender');
  const mail = query('email-sending', 'subdomains', 'dns', 'status', account.id);
  requireSetting(mail.status === 'ready' && !mail.errors?.length, 'sender DNS');
  requireSetting(dns.some(r => r.type === 'TXT' && r.name === '_dmarc.' + sender
    && /(?:^|;)\s*p=reject\s*(?:;|"?$)/i.test(r.content)), 'sender DMARC');
  const keys = get('workers', 'secrets', 'list', '--worker', 'kikyono-violets');
  for (const key of ['CONTACT_RECIPIENT', 'CONTACT_SIGNING_KEY']) {
    requireSetting(keys.some(k => k.name === key), 'missing Worker secret ' + key);
  }
}

if (import.meta.main) {
  verifyZone();
  console.log('Verified Cloudflare DNS, TLS, forwarding, API protection, email DNS and Worker secret names.');
}
