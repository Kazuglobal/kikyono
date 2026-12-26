import assert from 'node:assert/strict';
import { test } from 'node:test';
import { initialState, recordScan, recordContact, reserve, finish } from '../monitor/status.mjs';

const minute = 60_000;
const morning = Date.parse('2026-12-27T00:00:00Z');
const tick = (state, when, readings = { site: true }) => recordScan(state, when, readings, ['/main.js']);
const kinds = state => state.pending.map(mail => mail.kind);

test('one report at 09:00 JST, no surprise install report, ignores duplicate or out-of-order cron', () => {
  const start = morning - 3 * minute;
  const state = initialState(start);
  tick(state, start);
  tick(state, morning - minute);
  assert.deepEqual(state.pending, []);
  for (const when of [morning, morning, morning - minute, morning + minute]) tick(state, when);
  assert.deepEqual(kinds(state), ['daily']);
  const [report] = state.pending;
  assert.match(report.subject, /セキュリティ日報 2026-12-27｜一部未点検/);
  assert.match(report.text, /2026-12-27 08:57 〜 2026-12-27 09:00/);
  assert.match(report.text, /定期点検　3 回（未実行 1 回）/);
  for (let i = 2; i <= 1440; i++) tick(state, morning + i * minute);
  assert.deepEqual(kinds(state), ['daily', 'daily']);
  assert.match(state.pending[1].subject, /2026-12-28｜異常なし/);
  assert.match(state.pending[1].text, /定期点検　1440 回/);
});

test('a missed midnight catches up once and a prolonged gap is reported, then cleared', () => {
  const state = initialState(morning - 6 * minute);
  tick(state, morning - 6 * minute);
  tick(state, morning + minute);
  assert.deepEqual(kinds(state), ['alert', 'daily']);
  assert.match(state.pending[1].subject, /要確認/);
  assert.match(state.pending[1].text, /監視の中断/);
  tick(state, morning + 2 * minute);
  assert.deepEqual(kinds(state), ['alert', 'daily', 'recovery']);
  assert.deepEqual(state.open, {});
});

test('each transition notifies once, simultaneous issues are grouped and partial checks never clear unseen issues', () => {
  const start = morning + minute;
  const state = initialState(start);
  tick(state, start, { headers: false, dmarc: false, 'file:/main.js': false });
  tick(state, start + minute, { headers: false, spf: true });
  assert.deepEqual(kinds(state), ['alert']);
  tick(state, start + 2 * minute, { headers: true });
  assert.deepEqual(Object.keys(state.open), ['dmarc', 'file:/main.js']);
  assert.match(state.pending[1].text, /DMARC/);
  recordScan(state, start + 3 * minute, { dmarc: true }, ['/new.js']);
  assert.deepEqual(state.open, {});
  tick(state, start + 4 * minute, { headers: false });
  assert.deepEqual(kinds(state), ['alert', 'recovery', 'recovery', 'alert']);
});

test('contact outcomes use fixed inputs and real successes; a normal health probe cannot clear a delivery failure', () => {
  const state = initialState(morning);
  assert.throws(() => recordContact(state, 'untrusted@example.test', morning), /Unknown/);
  recordContact(state, 'unavailable', morning);
  recordContact(state, 'failed', morning + 1);
  recordContact(state, 'failed', morning + 2);
  tick(state, morning + minute, { api: true });
  assert.deepEqual(Object.keys(state.open), ['delivery']);
  assert.equal(state.totals.failures, 2);
  assert.deepEqual(kinds(state), ['alert', 'alert']);
  recordContact(state, 'sent', morning + 2 * minute);
  recordContact(state, 'sent', morning + 3 * minute);
  assert.deepEqual(kinds(state), ['alert', 'alert', 'recovery']);
  assert.ok(!JSON.stringify(state).includes('example.test'));
});

test('five blocked requests in a rolling five minutes raise one alert until ten quiet minutes', () => {
  const state = initialState(morning);
  recordContact(state, 'blocked', morning - 5 * minute);
  for (let i = 0; i < 4; i++) recordContact(state, 'blocked', morning + i);
  assert.equal(state.pending.length, 0);
  for (let i = 4; i < 100; i++) recordContact(state, 'blocked', morning + i);
  assert.equal(state.blocks.length, 5);
  assert.deepEqual(kinds(state), ['alert']);
  for (let i = 1; i <= 10; i++) tick(state, morning + i * minute);
  assert.deepEqual(kinds(state), ['alert']);
  tick(state, morning + 11 * minute);
  assert.deepEqual(kinds(state), ['alert', 'recovery']);
  assert.equal(state.blocks.length, 0);
});

test('a persistent lease prevents concurrent sends, backs off, and ignores stale receipts after restart', () => {
  let state = initialState(morning);
  tick(state, morning);
  const first = reserve(state, morning);
  state = structuredClone(state);
  assert.equal(reserve(state, morning + minute), null);
  const retry = reserve(state, morning + 3 * minute);
  finish(state, first, true, morning + 3 * minute);
  assert.equal(state.pending.length, 1);
  finish(state, retry, false, morning + 3 * minute);
  assert.equal(reserve(state, morning + 4 * minute), null);
  const third = reserve(state, morning + 5 * minute);
  assert.equal(third.id, first.id);
  finish(state, third, true, morning + 5 * minute);
  assert.equal(state.pending.length, 0);
  assert.equal(state.totals.retries, 1);
});

test('flapping during a mail outage cannot grow state without bound or lose the leased head', () => {
  const state = initialState(morning);
  tick(state, morning);
  const first = reserve(state, morning);
  for (let i = 1; i <= 150; i++) tick(state, morning + i * minute, { api: i % 2 === 0 });
  assert.ok(state.pending.length <= 8);
  assert.equal(state.pending[0].id, first.id);
  assert.deepEqual(state.open, {});
  assert.equal(state.totals.incidents, 75);
  assert.equal(state.totals.recoveries, 75);
});

test('the daily digest identifies resolved incidents even when all current readings are healthy', () => {
  const state = initialState(morning - 2 * minute);
  tick(state, morning - 2 * minute, { headers: false });
  tick(state, morning - minute, { headers: true });
  tick(state, morning);
  const report = state.pending.at(-1);
  assert.match(report.subject, /現在は正常/);
  assert.match(report.text, /期間中の変化/);
  assert.match(report.text, /セキュリティヘッダーとキャッシュ設定　異常 1 件／復旧 1 件/);
  assert.deepEqual(state.totals.changes, {});
});
