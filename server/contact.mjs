import { securityHeaders } from './headers.mjs';

const MAX_BODY = 12 * 1024;
const limits = {
  guardianName: 80, childName: 80, grade: 8, email: 254, phone: 26,
  inquiryType: 24, preferredDate: 100, baseballExperience: 24, message: 2000,
  consent: 8, website: 0,
};
const grades = ['年長', '1年生', '2年生', '3年生', '4年生', '5年生', '6年生'];
const inquiries = ['体験希望', '見学希望', '入団相談', '練習試合の相談', 'その他'];
const experience = ['', '初めて', 'キャッチボール程度', 'チーム経験あり'];

function validEmail(email) {
  const [local, domain, extra] = email.split('@');
  return extra === undefined && domain?.includes('.') && local.length <= 64
    && /^[a-z0-9!#$%&'*+/=?^_{}|~-]+(?:\.[a-z0-9!#$%&'*+/=?^_{}|~-]+)*$/i.test(local)
    && domain.split('.').every(part => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(part));
}

function validate(input) {
  if (!input || Array.isArray(input) || typeof input !== 'object'
    || Object.keys(input).some(key => !Object.hasOwn(limits, key))) return null;

  const data = {};
  for (const [key, max] of Object.entries(limits)) {
    const raw = Object.hasOwn(input, key) ? input[key] : '';
    if (typeof raw !== 'string' || !raw.isWellFormed()) return null;
    const value = key === 'message' ? raw.replace(/\r\n?/g, '\n') : raw;
    if (value.length > max || /[\x00-\x09\x0b-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]/.test(value)
      || (key !== 'message' && value.includes('\n'))) return null;
    if (key !== 'website') data[key] = value.trim();
  }

  if (!data.guardianName || !validEmail(data.email) || data.consent !== '同意済み'
    || !grades.includes(data.grade) || !inquiries.includes(data.inquiryType)
    || !experience.includes(data.baseballExperience)) return null;

  if (data.phone) {
    const number = data.phone.normalize('NFKC');
    if (!/^\+?[0-9() -]+$/.test(number) || !/^\d{7,15}$/.test(number.replace(/\D/g, ''))) return null;
  }
  return data;
}

function reply(status, requestId) {
  return Response.json(requestId ? { success: true, requestId } : { success: false }, {
    status,
    headers: {
      'Cache-Control': 'private, no-store',
      ...securityHeaders,
      ...(status === 405 ? { Allow: 'POST' } : {}),
    },
  });
}

// Limit bytes even for streamed requests with no Content-Length.
async function readJson(message, limit) {
  const length = Number(message.headers.get('content-length') ?? '0');
  if (!Number.isSafeInteger(length) || length < 0 || length > limit) throw new RangeError();
  if (!message.body) throw new SyntaxError();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0;
  let json = '';
  for await (const chunk of message.body) {
    size += chunk.byteLength;
    if (size > limit) throw new RangeError();
    json += decoder.decode(chunk, { stream: true });
  }
  return JSON.parse(json + decoder.decode());
}

function isJson(headers) {
  return /^application\/json(?:\s*;\s*charset\s*=\s*utf-8)?$/i.test(headers.get('content-type') || '');
}

export const SITE = 'https://kikyono-violets.xyz';
const FROM = 'contact@notify.kikyono-violets.xyz';

async function quotaKeys(secret, clientIp, data) {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  async function digest(value) {
    const bytes = await crypto.subtle.sign('HMAC', key, encoder.encode(value));
    return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
  }

  const email = data.email.toLowerCase();
  const [client, sender, fingerprint] = await Promise.all([
    digest('client:' + clientIp),
    digest('sender:' + email),
    digest('form:' + JSON.stringify({ ...data, email })),
  ]);
  return { client, sender, fingerprint };
}

function notification(to, data, requestId) {
  return {
    to,
    from: FROM,
    replyTo: data.email,
    subject: '【桔梗野バイオレッツ】' + data.inquiryType,
    text: [
      '桔梗野バイオレッツの公式サイトからお問い合わせがありました。',
      '受付 ID　' + requestId,
      '受付日時　' + new Date().toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' }) + '（日本時間）',
      '',
      '保護者のお名前　' + data.guardianName,
      'お子さまのお名前　' + data.childName,
      '学年　' + data.grade,
      'メールアドレス　' + data.email,
      '電話番号　' + data.phone,
      'お問い合わせ種別　' + data.inquiryType,
      '希望日時　' + data.preferredDate,
      '野球経験　' + data.baseballExperience,
      '個人情報の取り扱い　' + data.consent,
      '',
      'お問い合わせ内容',
      data.message,
    ].join('\n'),
  };
}

async function submitContact(request, env, ctx) {
  if (request.method !== 'POST') return reply(405);
  const url = new URL(request.url);
  const site = request.headers.get('sec-fetch-site');
  if (url.origin !== SITE || request.headers.get('origin') !== SITE
    || (site !== null && site !== 'same-origin')) return reply(403);
  if (url.search) return reply(400);
  if (!isJson(request.headers) || request.headers.has('content-encoding')) return reply(415);

  const { CONTACT_RECIPIENT: recipient, CONTACT_SIGNING_KEY: secret } = env;
  if (typeof recipient !== 'string' || recipient.length > limits.email || !validEmail(recipient)
    || !/^[a-f0-9]{64}$/.test(secret || '') || !env.EMAIL?.send
    || !env.CONTACT_RATE?.limit || !ctx.exports?.ContactQuota) return reply(503);

  let data;
  try {
    data = validate(await readJson(request, MAX_BODY));
  } catch (error) {
    return reply(error instanceof RangeError ? 413 : 400);
  }
  if (!data) return reply(400);

  // Only use the address supplied by the Cloudflare edge, never forwarding chains.
  const clientIp = request.headers.get('cf-connecting-ip') || 'unknown';
  try {
    const keys = await quotaKeys(secret, clientIp, data);
    const limit = await env.CONTACT_RATE.limit({ key: keys.client });
    if (!limit.success) return reply(429);
    const quota = ctx.exports.ContactQuota.getByName('team-inbox');
    if (!await quota.reserve(keys)) return reply(429);
  } catch {
    report(env, ctx, 'unavailable');
    return reply(503);
  }

  const requestId = 'violets-' + crypto.randomUUID();
  try {
    const receipt = await env.EMAIL.send(notification(recipient, data, requestId));
    if (typeof receipt?.messageId === 'string' && receipt.messageId.trim()) return reply(200, requestId);
  } catch {
    // The provider may have accepted the message. Never log or retry a submission here.
  }
  return reply(502);
}

// The monitor only sees a fixed outcome. Its availability must never change
// the form response, block a submission or cause a contact email retry.
function report(env, ctx, outcome) {
  if (!env.MONITOR) return;
  ctx.waitUntil(Promise.resolve().then(() => env.MONITOR.report(outcome))
    .catch(() => console.warn('contact-monitor-unavailable')));
}

export async function handleContact(request, env, ctx) {
  const response = await submitContact(request, env, ctx);
  const outcome = { 200: 'sent', 403: 'blocked', 413: 'blocked', 429: 'blocked', 502: 'failed' }[response.status];
  if (outcome) report(env, ctx, outcome);
  return response;
}
