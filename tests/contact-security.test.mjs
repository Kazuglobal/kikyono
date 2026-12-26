import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { handleContact, SITE as origin } from '../server/contact.mjs';
import { securityHeaders } from '../server/headers.mjs';

const config = {
  CONTACT_RECIPIENT: 'team@example.test',
  CONTACT_SIGNING_KEY: randomBytes(32).toString('hex'),
};
const form = {
  guardianName: 'テスト 保護者', email: 'parent+contact@example.test', grade: '4年生',
  inquiryType: '体験希望', consent: '同意済み', phone: '090-0000-0000',
  preferredDate: '土曜日', childName: 'サンプル', baseballExperience: '初めて',
  message: '練習の見学\n<確認> & 日時', website: '',
};

function post(data = form, headers = {}, url = origin + '/api/contact') {
  return new Request(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin, 'cf-connecting-ip': '192.0.2.10', ...headers },
    body: typeof data === 'string' ? data : JSON.stringify(data),
  });
}

function setup() {
  const messages = [];
  const packets = [];
  const rates = [];
  const env = {
    ...config,
    EMAIL: { async send(message) { messages.push(message); return { messageId: 'provider-id' }; } },
    CONTACT_RATE: { async limit({ key }) { rates.push(key); return { success: true }; } },
  };
  const quota = { async reserve(keys) { packets.push(keys); return true; } };
  const ctx = { exports: { ContactQuota: { getByName(name) {
    assert.equal(name, 'team-inbox');
    return quota;
  } } } };
  const submit = (data, headers) => handleContact(post(data, headers), env, ctx);
  return { env, ctx, submit, messages, packets, rates, quota };
}

test('same-origin JSON → fixed private recipient → confirmed receipt', async () => {
  const { messages, submit, packets, rates } = setup();
  const response = await submit();
  assert.equal(response.status, 200);
  assert.match(response.headers.get('cache-control'), /no-store/);
  for (const [key, value] of Object.entries(securityHeaders)) assert.equal(response.headers.get(key), value);
  const receipt = await response.json();
  assert.equal(receipt.success, true);
  assert.match(receipt.requestId, /^violets-[a-f0-9-]{36}$/);
  assert.deepEqual(Object.keys(receipt).sort(), ['requestId', 'success']);
  assert.equal(messages.length, 1);
  const [message] = messages;
  assert.equal(message.to, config.CONTACT_RECIPIENT);
  assert.equal(message.from, 'contact@notify.kikyono-violets.xyz');
  assert.equal(message.replyTo, form.email);
  assert.deepEqual(Object.keys(message).sort(), ['from', 'replyTo', 'subject', 'text', 'to']);
  assert.ok(message.text.includes(receipt.requestId));
  for (const value of Object.values(form)) if (value) assert.ok(message.text.includes(value));
  assert.deepEqual(Object.keys(packets[0]).sort(), ['client', 'fingerprint', 'sender']);
  for (const value of Object.values(packets[0])) assert.match(value, /^[a-f0-9]{64}$/);
  assert.deepEqual(rates, [packets[0].client]);
});

test('optional fields, full-width numbers and multiline Japanese are preserved', async () => {
  const { messages, submit } = setup();
  const { guardianName, email, grade, inquiryType, consent } = form;
  assert.equal((await submit({ guardianName, email, grade, inquiryType, consent, message: '一行\r\n二行' })).status, 200);
  assert.ok(messages[0].text.includes('一行\n二行'));
  assert.equal((await submit({ ...form, message: 'あ'.repeat(2000), phone: '０９０－００００－００００' })).status, 200);
});

test('invalid or unsolicited data never reaches the mail provider', async () => {
  const { submit, packets } = setup();
  for (const invalid of [
    {}, [], null, '{', { ...form, guardianName: '　 ' }, { ...form, consent: false },
    { ...form, email: 'a@invalid' }, { ...form, email: 'a@example.test,b@example.test' },
    { ...form, email: 'a@example.test\r\n' }, { ...form, message: ['wrong type'] },
    { ...form, guardianName: '一\n二' }, { ...form, grade: '中学生' }, { ...form, phone: 'x' },
    { ...form, inquiryType: 'invalid' }, { ...form, baseballExperience: 'unknown' },
    { ...form, website: 'filled' }, { ...form, to: 'somebody@example.test' },
    { ...form, message: '一'.repeat(2001) }, { ...form, childName: '\u202e' },
    { ...form, preferredDate: 'x'.repeat(101) }, { ...form, message: '\ud800' },
  ]) assert.equal((await submit(invalid)).status, 400);
  assert.equal((await submit('大'.repeat(6000))).status, 413);
  assert.equal((await submit(form, { 'content-length': '99999' })).status, 413);
  assert.deepEqual(packets, []);
});

test('method, origin, type and missing configuration fail closed', async () => {
  const { env, ctx, packets } = setup();
  for (const [request, status] of [
    [new Request(origin + '/api/contact'), 405], [post(form, { origin: 'https://other.example' }), 403],
    [post(form, { origin: 'null' }), 403], [post(form, { 'sec-fetch-site': 'cross-site' }), 403],
    [post(form, { 'content-type': 'text/plain' }), 415], [post(form, { 'content-encoding': 'gzip' }), 415],
    [post(form, {}, origin + '/api/contact?a=1'), 400],
    [post(form, { origin: 'https://preview.example' }, 'https://preview.example/api/contact'), 403],
  ]) assert.equal((await handleContact(request, env, ctx)).status, status);
  for (const setting of [
    { CONTACT_SIGNING_KEY: 'short' }, { CONTACT_RECIPIENT: 'a@example.test,b@example.test' },
    { EMAIL: undefined }, { CONTACT_RATE: undefined },
  ]) assert.equal((await handleContact(post(), { ...env, ...setting }, ctx)).status, 503);
  assert.equal((await handleContact(post(), env, { exports: {} })).status, 503);
  assert.deepEqual(packets, []);
});

test('only Cloudflare client addresses and canonicalized form values affect rate keys', async () => {
  const { submit, packets, env } = setup();
  await submit();
  await submit({ ...form, email: form.email.toUpperCase() }, { 'x-forwarded-for': '192.0.2.99' });
  assert.deepEqual(packets[0], packets[1]);
  await submit({ ...form, message: '別の内容' }, { 'cf-connecting-ip': '2001:db8::2' });
  assert.notEqual(packets[0].client, packets[2].client);
  assert.notEqual(packets[0].fingerprint, packets[2].fingerprint);
  assert.equal(packets[0].sender, packets[2].sender);
  env.CONTACT_SIGNING_KEY = randomBytes(32).toString('hex');
  await submit();
  for (const key of Object.keys(packets[0])) assert.notEqual(packets[0][key], packets[3][key]);
});

test('a denial or failure at either quota check blocks all mail', async () => {
  const { submit, env, quota, messages, packets } = setup();
  env.CONTACT_RATE.limit = async () => ({ success: false });
  assert.equal((await submit()).status, 429);
  assert.deepEqual(packets, []);
  env.CONTACT_RATE.limit = async () => ({ success: true });
  quota.reserve = async () => false;
  assert.equal((await submit()).status, 429);
  quota.reserve = async () => { throw new Error('storage unavailable'); };
  assert.equal((await submit()).status, 503);
  assert.deepEqual(messages, []);
});

test('provider failures and invalid receipts never leak data or cause retries', async () => {
  for (const receipt of [null, {}, { messageId: '' }, { messageId: 123 }, new Error(form.email)]) {
    const { submit, env } = setup();
    let calls = 0;
    env.EMAIL.send = async () => {
      calls++;
      if (receipt instanceof Error) throw receipt;
      return receipt;
    };
    const response = await submit();
    assert.equal(response.status, 502);
    assert.equal(calls, 1);
    assert.deepEqual(await response.json(), { success: false });
  }
});

test('invalid UTF-8 and oversized streamed requests do not reach the quota ledger', async () => {
  const { env, ctx, packets } = setup();
  for (const [body, status] of [[new Uint8Array([0xc0, 0x80]), 400], [new Uint8Array(12289), 413]]) {
    const request = new Request(origin + '/api/contact', {
      method: 'POST', headers: { origin, 'content-type': 'application/json' },
      body: new ReadableStream({ start(controller) { controller.enqueue(body); controller.close(); } }),
      duplex: 'half',
    });
    assert.equal((await handleContact(request, env, ctx)).status, status);
  }
  assert.deepEqual(packets, []);
});

test('valid requests for all supported grades and enquiry types match the server validator', async () => {
  const template = readFileSync(new URL('../src/components/footer/footer.component.html', import.meta.url), 'utf8');
  for (const name of ['grade', 'inquiryType', 'baseballExperience']) {
    const select = template.split('<select name="' + name + '"')[1].split('</select>')[0];
    const values = [...select.matchAll(/<option value="([^"]+)"/g)];
    assert.ok(values.length > 0);
    for (const [, value] of values) {
      const { submit, messages } = setup();
      assert.equal((await submit({ ...form, [name]: value })).status, 200, value);
      assert.ok(messages[0].text.includes(value));
    }
  }
});

test('monitor receives fixed outcomes only; health probes are silent and callbacks cannot disrupt contact mail', async () => {
  const { env, ctx, quota, submit, messages } = setup();
  const events = [];
  const pending = [];
  ctx.waitUntil = promise => pending.push(promise);
  env.MONITOR = { report(...args) { events.push(args); } };
  assert.equal((await submit({})).status, 400);
  assert.equal((await submit()).status, 200);
  assert.equal((await submit(form, { origin: 'https://invalid.example' })).status, 403);
  assert.equal((await submit('x'.repeat(12289))).status, 413);
  env.EMAIL.send = async () => null;
  assert.equal((await submit()).status, 502);
  quota.reserve = async () => false;
  assert.equal((await submit()).status, 429);
  quota.reserve = async () => { throw Error('unreachable'); };
  assert.equal((await submit()).status, 503);
  await Promise.all(pending);
  assert.deepEqual(events, [['sent'], ['blocked'], ['blocked'], ['failed'], ['blocked'], ['unavailable']]);
  assert.equal(messages.length, 1);
  const other = setup();
  other.ctx.waitUntil = ctx.waitUntil;
  other.env.MONITOR = { async report() { throw Error('offline'); } };
  assert.equal((await other.submit()).status, 200);
  await Promise.all(pending);
  assert.equal(other.messages.length, 1);
});
