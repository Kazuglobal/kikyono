const HOST = 'kikyono-violets.xyz';
const ORIGIN = 'https://' + HOST;
const MAIL = 'notify.' + HOST;
const BOUNCE = 'cf-bounce.' + MAIL;
const MINUTE = 60_000;

function sameSet(actual, expected) {
  return actual.length === expected.length && expected.every(name => actual.includes(name));
}

export const dnsChecks = [
  ['ns', HOST, 'NS', records => sameSet(records, ['jaziel.ns.cloudflare.com', 'magnolia.ns.cloudflare.com'])],
  ['spf', BOUNCE, 'TXT', records => sameSet(records.filter(r => /^v=spf1/i.test(r)),
    ['v=spf1 include:_spf.mx.cloudflare.net ~all'])],
  ['dkim', 'cf-bounce._domainkey.' + MAIL, 'TXT', records => records.length === 1
    && /^v=DKIM1;/i.test(records[0]) && /(?:^|;)\s*p=[A-Za-z0-9+/]{100,}={0,2}(?:;|$)/.test(records[0])],
  ['dmarc', '_dmarc.' + MAIL, 'TXT', records => records.length === 1 && /^v=DMARC1;/i.test(records[0])
    && /(?:^|;)\s*p=reject\s*(?:;|$)/i.test(records[0])],
  ['mx', BOUNCE, 'MX', records => sameSet(records.map(r => r.replace(/^\d+\s+/, '')),
    [1, 2, 3].map(i => 'route' + i + '.mx.cloudflare.net'))],
];

async function request(send, url, options = {}) {
  return send(url, { ...options, redirect: 'manual', signal: AbortSignal.timeout(7000) });
}

// An unexpectedly large or chunked response must not exhaust the monitor's
// memory and suppress the very alert it is supposed to produce.
async function readBounded(response, maxBytes) {
  if (!response.body) throw Error('Empty response');
  const bytes = new Uint8Array(maxBytes);
  let size = 0;
  for await (const chunk of response.body) {
    if (size + chunk.length > maxBytes) throw Error('Oversized response');
    bytes.set(chunk, size);
    size += chunk.length;
  }
  return bytes.subarray(0, size);
}

async function matches(response, expected) {
  const bytes = await readBounded(response, expected.size);
  if (bytes.length !== expected.size) return false;
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('') === expected.hash;
}

async function dns(send, check) {
  const [, name, type, validate] = check;
  const res = await request(send, 'https://cloudflare-dns.com/dns-query?name=' + name + '&type=' + type,
    { headers: { Accept: 'application/dns-json' } });
  if (res.status !== 200) return false;
  const answer = JSON.parse(new TextDecoder().decode(await readBounded(res, 8192)));
  if (answer.Status !== 0 || answer.TC || !Array.isArray(answer.Answer)) return false;
  const records = answer.Answer.filter(r => r.type === ({ NS: 2, MX: 15, TXT: 16 })[type]
    && r.name.toLowerCase().replace(/\.$/, '') === name)
    .map(r => type === 'TXT' ? r.data.replace(/"\s*"/g, '').replace(/^"|"$/g, '') : r.data.toLowerCase().replace(/\.$/, ''));
  return validate(records);
}

async function redirect(send, url, status, target) {
  const res = await request(send, url);
  await res.body?.cancel();
  return res.status === status && res.headers.get('location') === target;
}

function protectedBy(res, headers) {
  return Object.entries(headers).every(([name, value]) => res.headers.get(name) === value);
}

// Empty JSON exercises origin, configuration and validation, but cannot reserve
// quota or produce a contact email. No mailbox, user data or secrets in the probe.
async function contact(send, headers) {
  const res = await request(send, ORIGIN + '/api/contact', {
    method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/json' }, body: '{}',
  });
  if (res.status !== 400 || !protectedBy(res, headers)
    || !/\bno-store\b/.test(res.headers.get('cache-control') || '')) return false;
  return new TextDecoder().decode(await readBounded(res, 64)) === '{"success":false}';
}

async function file(send, expected, headers) {
  const home = expected.path === '/';
  const res = await request(send, ORIGIN + expected.path, home
    ? { headers: { Accept: 'text/html,application/xhtml+xml', 'Sec-Fetch-Dest': 'document' } } : {});
  if (res.status !== 200) {
    await res.body?.cancel();
    return home ? { site: false } : false;
  }
  const safe = protectedBy(res, headers) && (!home ||
    (/\bno-transform\b/.test(res.headers.get('cache-control') || '') && !/noindex/i.test(res.headers.get('x-robots-tag') || '')));
  const same = await matches(res, expected).catch(() => false);
  return home ? { site: true, headers: safe, html: same } : safe && same;
}

const delay = () => new Promise(resolve => setTimeout(resolve, 1500));

async function confirmed(key, check, pause) {
  const read = async () => {
    try {
      const result = await check();
      return typeof result === 'boolean' ? { [key]: result } : result;
    } catch {
      return { [key]: false };
    }
  };
  const first = await read();
  if (Object.values(first).every(Boolean)) return first;
  await pause();
  return read();
}

export async function scan(time, release, send = fetch, pause = delay) {
  const minute = Math.floor(time / MINUTE);
  const dnsCheck = dnsChecks[minute % dnsChecks.length];
  const critical = release.critical[minute % release.critical.length];
  const other = release.other[minute % release.other.length];
  const check = (key, probe) => confirmed(key, probe, pause);
  const asset = item => check('file:' + item.path, () => file(send, item, release.headers));
  const readings = await Promise.all([
    check('site', () => file(send, release.home, release.headers)),
    check('api', () => contact(send, release.headers)),
    check('https', () => redirect(send, 'http://' + HOST + '/', 301, ORIGIN + '/')),
    check('www', () => redirect(send, 'https://www.' + HOST + '/robots.txt?check=1', 307, ORIGIN + '/robots.txt?check=1')),
    check(dnsCheck[0], () => dns(send, dnsCheck)),
    asset(critical),
  ]);
  // At most six simultaneous outbound connections. Don't create a new incident
  // for each file when the whole site is down.
  const result = Object.assign({}, ...readings);
  if (result.site) Object.assign(result, await asset(other));
  else delete result['file:' + critical.path];
  return result;
}
