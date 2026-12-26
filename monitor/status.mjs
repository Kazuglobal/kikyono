const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const SERVICE = '桔梗野バイオレッツ';
const DOMAIN = 'kikyono-violets.xyz';

const labels = {
  site: 'トップページの応答',
  headers: 'セキュリティヘッダーとキャッシュ設定',
  html: 'トップページと公開版の一致',
  api: '問い合わせフォームの受付設定・入力保護',
  https: 'HTTP から HTTPS への転送',
  www: 'www から公式サイトへの転送',
  ns: 'ドメインのネームサーバー',
  spf: '送信元の認証設定（SPF）',
  dkim: '電子署名の公開鍵（DKIM）',
  dmarc: 'なりすましメールの拒否設定（DMARC）',
  mx: 'エラーメールの受信設定（MX）',
  delivery: '問い合わせメールの送信受付',
  quota: '問い合わせフォームの送信制限機能',
  abuse: 'フォームでの拒否の集中（5分で5件以上）',
  gap: '監視の中断（点検が5分以上空きました）',
};

function label(key) {
  if (key.startsWith('file:')) return '公開ファイルの応答・内容・保護設定　' + key.slice(5);
  return labels[key];
}

function jst(ms) {
  return new Date(ms + 9 * 60 * MINUTE).toISOString().slice(0, 16).replace('T', ' ');
}

function totals(from) {
  return { from, checks: 0, missed: 0, incidents: 0, recoveries: 0, blocked: 0, failures: 0, retries: 0, changes: {} };
}

export function initialState(now) {
  return {
    lastScan: null, open: {}, blocks: [], totals: totals(now),
    pending: [], sequence: 0,
  };
}

function current(state) {
  const lines = Object.entries(state.open).map(([code, start]) => '・' + label(code) + '（' + jst(start) + ' から）');
  return lines.length ? ['現在も確認が必要な項目', ...lines] : ['現在、点検した範囲に継続中の異常はありません。'];
}

function enqueue(state, at, kind, title, lines) {
  const item = {
    id: ++state.sequence, kind, due: at, attempts: 0,
    subject: '【' + SERVICE + '】' + title,
    text: [...lines, '', '対象　' + DOMAIN, '時刻はすべて日本時間です。'].join('\n'),
  };
  // Preserve the in-flight item. Limit stale mail after a prolonged outage by
  // coalescing overflow into a single snapshot; the daily counts remain complete.
  if (state.pending.length >= 8) {
    const first = state.pending[0];
    const daily = kind === 'daily' ? item : state.pending.slice(1).findLast(m => m.kind === 'daily');
    state.pending = [first];
    if (daily) state.pending.push(daily);
    enqueue(state, at, 'digest', '通知の遅延と現在の状況', [
      jst(at) + ' 時点', '通知が滞ったため、未送信の変化をまとめました。', ...current(state),
    ]);
    return;
  }
  state.pending.push(item);
}

function transition(state, readings, at) {
  const opened = [];
  const closed = [];
  const changes = state.totals.changes ??= {};
  for (const [key, healthy] of Object.entries(readings)) {
    if (!Object.hasOwn(labels, key) && !key.startsWith('file:/')) continue;
    if (!healthy && !Object.hasOwn(state.open, key)) {
      state.open[key] = at;
      state.totals.incidents++;
      (changes[key] ??= { opened: 0, closed: 0 }).opened++;
      opened.push(key);
    } else if (healthy && Object.hasOwn(state.open, key) && at >= state.open[key]) {
      closed.push('・' + label(key) + '（' + jst(state.open[key]) + ' から）');
      delete state.open[key];
      state.totals.recoveries++;
      (changes[key] ??= { opened: 0, closed: 0 }).closed++;
    }
  }
  if (!opened.length && !closed.length) return;
  const lines = ['確認時刻　' + jst(at), ''];
  if (opened.length) {
    lines.push('新たに異常を検知しました。', ...opened.map(code => '・' + label(code)), '');
    if (opened.includes('abuse')) lines.push('不正利用の確定ではありません。フォームの拒否が10分間止まると解除します。', '');
    if (opened.includes('delivery')) lines.push('問い合わせが届いていない可能性があります。次に実際の送信受付が成功した時点で復旧をお知らせします。', '');
    lines.push('Cloudflare 管理画面で該当する設定と直近の変更・障害を確認してください。', '');
  }
  if (closed.length) lines.push('復旧を確認した項目', ...closed, '');
  const title = opened.length ? (closed.length ? '異常検知・一部復旧' : '異常検知') : '復旧のお知らせ';
  enqueue(state, at, opened.length ? 'alert' : 'recovery', title, [...lines, ...current(state)]);
}

function daily(state, at) {
  const t = state.totals;
  const date = jst(at).slice(0, 10);
  const result = Object.keys(state.open).length ? '要確認'
    : t.missed ? '一部未点検' : t.incidents || t.recoveries ? '現在は正常' : '異常なし';
  const changes = Object.entries(t.changes || {}).map(([key, value]) =>
    '・' + label(key) + '　異常 ' + value.opened + ' 件／復旧 ' + value.closed + ' 件');
  enqueue(state, at, 'daily', 'セキュリティ日報 ' + date + '｜' + result, [
    '集計期間　' + jst(t.from) + ' 〜 ' + jst(at),
    ...current(state), '',
    '定期点検　' + t.checks + ' 回（未実行 ' + t.missed + ' 回）',
    '異常検知　' + t.incidents + ' 件　　復旧　' + t.recoveries + ' 件',
    'フォームでの拒否　' + t.blocked + ' 件　　問い合わせメール送信エラー　' + t.failures + ' 件',
    '監視メールの送信失敗　' + t.retries + ' 回', '',
    ...(changes.length ? ['期間中の変化', ...changes, ''] : []),
    '点検項目',
    '・サイトの応答、HTTPS と www 転送、セキュリティヘッダー',
    '・公開内容と配信ファイルの照合、問い合わせフォームの入力保護',
    '・ネームサーバー、メール認証と受信設定（SPF・DKIM・DMARC・MX）',
    '・フォームの拒否の集中、実際の問い合わせメールの送信エラー',
    '', 'ファイルと DNS は順番に点検します。受信箱への到着や、監視対象外の攻撃は確認できません。',
  ]);
  state.totals = totals(at);
}

// Cron time is UTC. UTC midnight is 09:00 in Japan. Use scheduled time, not
// completion time. A repeated, delayed or out-of-order tick must not resend.
export function recordScan(state, time, readings, files) {
  const at = Math.floor(time / MINUTE) * MINUTE;
  const previous = state.lastScan;
  if (previous !== null && at <= previous) return;
  const gap = previous === null ? 0 : at - previous;
  state.totals.checks++;
  state.totals.missed += Math.max(0, gap / MINUTE - 1);
  state.lastScan = at;
  const results = { ...readings, gap: gap < 5 * MINUTE };
  if (!state.blocks.length || state.blocks.at(-1) <= at - 10 * MINUTE) {
    state.blocks = [];
    results.abuse = true;
  }
  // An asset retired by a verified release is no longer expected to exist.
  for (const key of Object.keys(state.open)) {
    if (key.startsWith('file:') && !files.includes(key.slice(5))) results[key] = true;
  }
  transition(state, results, at);
  if (previous === null ? at % DAY === 0 : Math.floor(at / DAY) > Math.floor(previous / DAY)) daily(state, at);
}

// The private service accepts only fixed outcomes, never arbitrary mail text,
// IP addresses, submission identifiers, request data or a recipient.
export function recordContact(state, event, at) {
  switch (event) {
    case 'sent': return transition(state, { delivery: true, quota: true }, at);
    case 'failed':
      state.totals.failures++;
      return transition(state, { delivery: false, quota: true }, at);
    case 'unavailable': return transition(state, { quota: false }, at);
    case 'blocked':
      state.totals.blocked++;
      state.blocks = [...state.blocks.filter(ms => ms > at - 5 * MINUTE), at].slice(-5);
      if (state.blocks.length >= 5) transition(state, { abuse: false }, at);
      return;
    default: throw Error('Unknown contact event');
  }
}

// Persist a lease before network I/O. A second caller cannot send the same
// head of the queue; abandoned sends become eligible for retry after restart.
export function reserve(state, now) {
  const mail = state.pending[0];
  if (!mail || mail.due > now) return null;
  mail.attempts++;
  mail.due = now + 3 * MINUTE;
  return { ...mail };
}

export function finish(state, mail, ok, now) {
  const head = state.pending[0];
  if (head?.id !== mail.id || head.attempts !== mail.attempts) return;
  if (ok) state.pending.shift();
  else {
    state.totals.retries++;
    head.due = now + Math.min(15, 2 ** (mail.attempts - 1)) * MINUTE;
  }
}
