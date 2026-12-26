import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readBuildOutput } from '@cloudflare/build-output-utils';
import { scan, dnsChecks } from '../monitor/checks.mjs';

// Read only this monitor's records, without logging account identifiers,
// destination addresses, raw event metadata or the contents of notifications.
export function verifyRuntime(records, now, observe = false) {
  const rows = records.filter(r => r.$workers?.scriptName === 'kikyono-violets-monitor'
    && r.source?.message === 'monitor-check' && r.source.observe === observe)
    .map(r => r.source).sort((a, b) => b.time - a.time);
  if (!rows.length || now - rows[0].time > 3 * 60_000) throw Error('Monitor has no recent heartbeat');
  const latest = rows[0];
  if (latest.failed?.length || (!observe && (latest.pending !== 0 || latest.open !== 0))) {
    throw Error('Review current incidents and pending notifications in Workers Logs');
  }
  const recent = rows.filter(row => now - row.time <= 10 * 60_000);
  const coverage = new Set(recent.flatMap(row => row.checks));
  for (const key of ['site', 'headers', 'html', 'api', 'https', 'www', ...dnsChecks.map(([name]) => name)]) {
    if (!coverage.has(key)) throw Error('Monitor has not completed a recent cycle: ' + key);
  }
  if (observe && recent.some(row => row.failed?.length)) throw Error('Observation has recorded an anomaly');
  return new Date(latest.time).toISOString();
}

function verifyRemote(observe) {
  const name = 'kikyono-violets-monitor';
  const cli = fileURLToPath(new URL('./bin/cf', import.meta.resolve('cf/package.json')));
  const read = (...args) => {
    try {
      return JSON.parse(execFileSync(process.execPath, [cli, ...args], {
        encoding: 'utf8', timeout: 30_000, maxBuffer: 4_000_000, stdio: ['ignore', 'pipe', 'pipe'],
      }));
    } catch {
      throw Error('Unable to read Cloudflare monitor settings or logs. Check account access.');
    }
  };
  const worker = read('workers', 'get', name);
  if (worker.name !== name || worker.subdomain?.enabled !== false || worker.subdomain?.previews_enabled !== false
    || !worker.observability?.logs?.enabled) throw Error('Unexpected monitor settings');
  if (!observe && !read('workers', 'secrets', 'list', '--worker', name).some(s => s.name === 'ALERT_RECIPIENT')) {
    throw Error('Missing notification recipient');
  }
  const now = Date.now();
  const log = read('o11y', 'telemetry', 'query', '--query-id', 'monitor-health', '--view', 'events',
    '--timeframe-from', String(now - 600_000), '--timeframe-to', String(now), '--limit', '100',
    '--parameters-filters', JSON.stringify([{ key: '$metadata.service', type: 'string', operation: 'eq', value: name }]));
  const last = verifyRuntime(log.events?.events || [], now, observe);
  console.log('Verified private monitor (' + (observe ? 'observe' : 'production') + ') and recent checks through ' + last);
}

if (import.meta.main) {
  const root = fileURLToPath(new URL('../monitor/', import.meta.url));
  const { bundleDir } = (await readBuildOutput(root)).workers.default;
  const { default: release } = await import(pathToFileURL(join(bundleDir, 'release.mjs')));
  const failed = new Set();
  const checked = new Set();
  for (let minute = 0; minute < dnsChecks.length; minute++) {
    const results = await scan(minute * 60_000, release);
    for (const [key, ok] of Object.entries(results)) {
      checked.add(key);
      if (!ok) failed.add(key);
    }
  }
  if (failed.size) throw Error('Live security checks failed: ' + [...failed].join(', '));
  console.log('Verified ' + checked.size + ' live checks including all DNS roles. No contact mail requested.');
  verifyRemote(process.argv[2] === 'observe');
}
