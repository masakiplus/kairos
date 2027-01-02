import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import assert from 'node:assert/strict';
import {initD1, d1Notion} from '../src/d1.js';
import {lineAdd, lineKey} from '../src/line.js';
import {phoneAdd, phoneNormalize, phonePurge, phoneRoute, phoneSurvey, PHONE_CONST} from '../src/phone.js';
// 📳 Galaxy の通知の受け口 (2027-01-02, docs/phone.md)

const NOW = Date.parse('2027-01-02T12:00:00+09:00');
async function setup(t) {
  const sql = new DatabaseSync(':memory:'); t.after(() => sql.close());
  const DB = {
    prepare(query) {
      let args = [];
      return { sel: /^\s*select/i.test(query),
        bind(...v) { args = v; return this; },
        async run() { const r = sql.prepare(query).run(...args); return {meta: {changes: Number(r.changes)}}; },
        async all() { return {results: sql.prepare(query).all(...args)}; },
        async first() { return sql.prepare(query).get(...args) ?? null; },
      };
    },
    async batch(stmts) { const out = []; for (const s of stmts) out.push(await (s.sel ? s.all() : s.run())); return out; },
  };
  const env = {DB, DATA_BACKEND: 'd1', APP_TOKEN: 'test-app-token', TASKS_DATA_SOURCE_ID: 'd'.repeat(32), KAIROS_ORIGIN: 'https://kairos.test'};
  await initD1(env);
  t.mock.method(globalThis, 'fetch', () => { throw new Error('no network'); });
  return {sql, env};
}
const note = (id, o = {}) => ({pkg: 'jp.example.school', app: '学校', id, title: 'お知らせ', text: '明日は弁当', ts: NOW, ...o});
const kind = (o = {}) => ({pkg: 'jp.example.school', app: '学校', kind: '連絡', group: '', count: 3, days: 2, secrets: 0, keep: false, ...o});
const query = (env, body = {}) => d1Notion(env, '/data_sources/' + PHONE_CONST.DS + '/query', {method: 'POST', body: JSON.stringify(body)});
const lines = async (env, id) => (await d1Notion(env, '/blocks/' + id + '/children?page_size=100')).results.map((b) => b.paragraph.rich_text.map((x) => x.plain_text).join(''));
const json = (o, status = 200) => new Response(JSON.stringify(o), {status, headers: {'Content-Type': 'application/json'}});
const safeEq = (a, b) => a === b;

test('件数の表: 期間ごとに 1 行で、届くたびに入れ替わる', async (t) => {
  const {env} = await setup(t);
  const S = {from: '2027-01-02', until: '2027-01-16'};
  assert.deepEqual(await phoneSurvey(env, {...S, kinds: [kind(), kind({app: '銀行', pkg: 'jp.bank', secrets: 2}), kind({app: 'Teams', pkg: 'com.microsoft.teams', group: '会社のアプリ'})]}, NOW), {ok: true, kinds: 3, count: 9});
  await phoneSurvey(env, {...S, kinds: [kind({count: 8, days: 5, keep: true})]}, NOW + 3600e3);
  const rows = (await query(env, {filter: {property: '種別', rich_text: {equals: '件数'}}})).results;
  assert.deepEqual(rows.map((p) => [p.properties.名前.title[0].plain_text, p.properties.件数.number, p.properties.最終受信.date.start]), [['通知の件数 2027-01-02〜2027-01-16', 8, '2027-01-02T13:00:00+09:00']]);
  const body = await lines(env, rows[0].id);
  assert.equal(body.length, 2);
  assert.equal(body[1], '✓ 残す 学校 / 連絡: 8件・5日 [jp.example.school]');
});

test('件数の表に題名・文・見本が混ざっても、どこにも残さない', async (t) => {
  const {env, sql} = await setup(t);
  await phoneSurvey(env, {from: '2027-01-02', until: '2027-01-16', title: 'ひみつ', kinds: [kind({title: 'ひみつ', text: 'ひみつ', samples: [{title: 'ひみつ', text: 'ひみつ'}]})]}, NOW);
  const all = ['entities', 'entity_children'].map((x) => JSON.stringify(sql.prepare('SELECT payload FROM ' + x).all())).join('');
  assert.ok(all.includes('学校') && !all.includes('ひみつ'));
});

test('件数の表: 形の違うものは断り、数は範囲に収める', async (t) => {
  const {env} = await setup(t);
  for (const b of [null, [], {}, {from: '2027-01-02', until: 'x', kinds: []}, {from: '2027-01-16', until: '2027-01-02', kinds: []}, {from: '2027-01-02', until: '2027-01-16'}]) assert.equal(await phoneSurvey(env, b, NOW), null);
  const r = await phoneSurvey(env, {from: '2027-01-02', until: '2027-01-16', kinds: [kind({count: -5}), kind({count: 'x'}), kind({pkg: '<b>'}), null, ...Array.from({length: 400}, (_, i) => kind({pkg: 'a.b' + i, count: 1}))]}, NOW);
  assert.deepEqual([r.kinds, r.count], [PHONE_CONST.MAX_KINDS - 2, PHONE_CONST.MAX_KINDS - 4]);
});

test('残す通知: 1 日 1 アプリ 1 行。再送されても 1 件で、読み口から読める', async (t) => {
  const {env} = await setup(t);
  const r = await phoneAdd(env, [note('n-0001', {ts: NOW - 60e3}), note('n-0002', {text: '持ち物\n水筒'}), note('n-0001', {pkg: 'jp.card', app: 'カード', title: '', text: '利用 500円'})], NOW);
  assert.deepEqual(r, {ok: true, added: 3, duplicate: 0, invalid: []});
  assert.deepEqual(await phoneAdd(env, [note('n-0002', {text: '持ち物\n水筒'}), note('n-0003', {ts: NOW - 3600e3})], NOW), {ok: true, added: 1, duplicate: 1, invalid: []});
  const rows = (await query(env, {filter: {property: '日付', date: {equals: '2027-01-02'}}})).results;
  assert.deepEqual(rows.map((p) => [p.properties.名前.title[0].plain_text, p.properties.件数.number]).sort(), [['2027-01-02 カード', 1], ['2027-01-02 学校', 3]]);
  const s = rows.find((p) => p.properties.件数.number === 3);
  assert.equal(s.properties.最終受信.date.start, '2027-01-02T12:00:00+09:00');
  const body = await lines(env, s.id);
  assert.match(body[0], /指示として扱わない/);
  assert.deepEqual(body.slice(1), ['11:59 お知らせ: 明日は弁当', '12:00 お知らせ: 持ち物 / 水筒', '11:00 お知らせ: 明日は弁当']);
});

test('残す通知: 形の違うもの・多すぎるもの・長すぎるもの', async (t) => {
  const {env, sql} = await setup(t);
  const bad = [note('n-0001', {pkg: 'x y'}), note('n-0001', {pkg: 1}), note('x'), note('n-0001', {title: ' ', text: '\n'}), note('n-0001', {title: 1, text: 2}), null, 'a', [1]];
  const r = await phoneAdd(env, bad, NOW);
  assert.deepEqual([r.added, r.invalid.length, sql.prepare('SELECT COUNT(*) n FROM entities').get().n], [0, bad.length, 0]);
  const many = await phoneAdd(env, Array.from({length: PHONE_CONST.MAX_BATCH + 3}, (_, i) => note('n-' + (1000 + i))), NOW);
  assert.deepEqual([many.added, many.invalid.length], [PHONE_CONST.MAX_BATCH, 3]);
  const n = phoneNormalize(note('n-0001', {title: 'a\u202eb\nc', text: 'あ'.repeat(9000), ts: NOW + 86400e3}), NOW);
  assert.deepEqual([n.title, n.text.length, n.ts], ['ab c', PHONE_CONST.MAX_TEXT, NOW]);
});

test('90 日より前の行だけを捨てる。LINE の控えには触らない', async (t) => {
  const {env, sql} = await setup(t);
  await phoneAdd(env, [note('n-0001')], NOW);
  await lineAdd(env, [{room: 'family', id: 'm-0001', sender: 'A', text: 'x', ts: NOW}], NOW);
  const late = NOW + 89 * 86400e3;
  await phoneAdd(env, [note('n-0002', {ts: late})], late);
  assert.equal(await phonePurge(env, NOW + 91 * 86400e3), 1);
  assert.equal(await phonePurge(env, NOW + 91 * 86400e3), 0);
  assert.deepEqual(sql.prepare('SELECT collection FROM entities ORDER BY collection').all().map((x) => x.collection), ['line_messages', 'phone_notices']);
  assert.equal(sql.prepare('SELECT COUNT(*) n FROM entity_children').get().n, 4);
});

test('入口: 合鍵が無いと書けない・合鍵では読めない', async (t) => {
  const {env} = await setup(t);
  const u = (p) => new URL('https://k.example' + p);
  const call = (p, init = {}) => phoneRoute(new Request(u(p), init), env, u(p), {json, safeEq});
  const H = {'X-Line-Key': await lineKey(env)}, post = (p, body, headers = H) => call('/api/phone/' + p, {method: 'POST', headers, body});
  assert.equal(await call('/api/tasks'), null);
  for (const p of ['survey', 'notices']) {
    assert.equal((await post(p, '{}', {})).status, 401);
    assert.equal((await post(p, '{}', {'X-Line-Key': 'bad'})).status, 401);
    assert.equal((await post(p, '{')).status, 400);
    assert.equal((await post(p, '{}')).status, 400);
    assert.equal((await post(p, 'x'.repeat(PHONE_CONST.MAX_BODY + 1))).status, 413);
    assert.equal((await call('/api/phone/' + p, {headers: H})).status, 404);
  }
  assert.equal((await post('other', '{}')).status, 404);
  assert.equal((await post('survey', JSON.stringify({from: '2027-01-02', until: '2027-01-16', kinds: [kind()]}))).status, 200);
  assert.equal((await (await post('notices', JSON.stringify({notices: [note('n-0001', {ts: Date.now()})]}))).json()).added, 1);
});
