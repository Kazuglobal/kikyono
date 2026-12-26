import { DurableObject } from 'cloudflare:workers';
import { handleContact, SITE } from './contact.mjs';
import { securityHeaders } from './headers.mjs';

const TEN_MINUTES = 600_000;
const DAY = 86_400_000;

// One ledger per receiving inbox. Only validated submissions reach this object.
// Contact details never cross the RPC boundary. The rolling day limit needs only timestamps.
export class ContactQuota extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS slots (
      created INTEGER NOT NULL, client TEXT, sender TEXT, fingerprint TEXT
    )`);
  }

  #prune(now) {
    const { sql } = this.ctx.storage;
    sql.exec('DELETE FROM slots WHERE created <= ?', now - DAY);
    sql.exec(`UPDATE slots SET client = NULL, sender = NULL, fingerprint = NULL
      WHERE created <= ? AND fingerprint IS NOT NULL`, now - TEN_MINUTES);
  }

  async #schedule() {
    const { next } = this.ctx.storage.sql.exec(`SELECT MIN(created +
      CASE WHEN fingerprint IS NULL THEN ? ELSE ? END) AS next FROM slots`, DAY, TEN_MINUTES).one();
    if (next !== null) await this.ctx.storage.setAlarm(next);
  }

  async reserve({ client, sender, fingerprint }) {
    if (![client, sender, fingerprint].every(value => /^[a-f0-9]{64}$/.test(value))) return false;
    const now = Date.now();
    this.#prune(now);
    const { sql } = this.ctx.storage;
    // Synchronous SQLite check and insertion, with no yield between them.
    const counts = sql.exec(`SELECT COUNT(*) AS daily, COUNT(fingerprint) AS recent,
      SUM(client = ?) AS byClient, SUM(sender = ?) AS bySender, SUM(fingerprint = ?) AS duplicates
      FROM slots`, client, sender, fingerprint).one();
    if (counts.daily >= 50 || counts.recent >= 10 || counts.byClient >= 5
      || counts.bySender >= 3 || counts.duplicates > 0) return false;

    sql.exec('INSERT INTO slots (created, client, sender, fingerprint) VALUES (?, ?, ?, ?)',
      now, client, sender, fingerprint);
    await this.#schedule();
    return true;
  }

  async alarm() {
    this.#prune(Date.now());
    await this.#schedule();
  }
}

function empty(status, extra = {}) {
  return new Response(null, { status, headers: { ...securityHeaders, 'Cache-Control': 'no-store', ...extra } });
}

// Workers Static Assets returns the full MP3 even for a Range request.
// Support the single-byte ranges media clients use to probe and seek this small clip.
async function serveAudio(request, response) {
  if (response.status !== 200) return response;
  const { headers } = response;
  headers.set('Accept-Ranges', 'bytes');
  const range = /^bytes=(\d*)-(\d*)$/i.exec(request.headers.get('range') || '');
  if (request.method !== 'GET' || !range || (!range[1] && !range[2])) return response;
  const validator = request.headers.get('if-range');
  if (validator && (validator.startsWith('W/') || validator !== headers.get('etag'))) return response;

  const bytes = await response.arrayBuffer();
  const size = bytes.byteLength;
  const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
  const end = range[1] && range[2] ? Math.min(size - 1, Number(range[2])) : size - 1;
  if (start > end || start >= size) {
    return empty(416, { 'Content-Range': 'bytes */' + size, 'Accept-Ranges': 'bytes' });
  }
  headers.set('Content-Range', 'bytes ' + start + '-' + end + '/' + size);
  headers.set('Content-Length', String(end - start + 1));
  return new Response(bytes.slice(start, end + 1), { status: 206, headers });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const read = request.method === 'GET' || request.method === 'HEAD';
    if (url.hostname === 'www.kikyono-violets.xyz' || url.protocol !== 'https:') {
      if (!read) return empty(403);
      return empty(307, { Location: SITE + url.pathname + url.search });
    }
    if (url.pathname === '/api/contact') return handleContact(request, env, ctx);
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) return empty(404);
    if (!read) return empty(405, { Allow: 'GET, HEAD' });

    // Explicit fetch routes can enter the script before the static asset router.
    // Always fall back to this deployment's verified assets, never to an origin.
    const asset = await env.ASSETS.fetch(request);
    const response = new Response(asset.body, asset);
    for (const [key, value] of Object.entries(securityHeaders)) response.headers.set(key, value);
    if (url.pathname === '/assets/sounds/yakyu-shoyouze.mp3') return serveAudio(request, response);
    return response;
  },
};
