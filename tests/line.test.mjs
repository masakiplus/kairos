import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import assert from 'node:assert/strict';
import {initD1, d1Notion} from '../src/d1.js';
import {lineAdd, lineKey, lineNormalize, linePurge, lineRoute, LINE_CONST} from '../src/line.js';
// 💬 LINE の家族の発言の受け口 (2026-12-27, docs/line.md)

const NOW = Date.parse('2026-12-27T12:00:00+09:00');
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
const msg = (id, o = {}) => ({room: 'family', label: '家族グループ', id, sender: 'Aさん', text: 'こんにちは', ts: NOW, ...o});
const query = (env, body = {}) => d1Notion(env, '/data_sources/' + LINE_CONST.DS + '/query', {method: 'POST', body: JSON.stringify(body)});
const lines = async (env, id) => (await d1Notion(env, '/blocks/' + id + '/children?page_size=100')).results.map((b) => b.paragraph.rich_text.map((x) => x.plain_text).join(''));
const json = (o, status = 200) => new Response(JSON.stringify(o), {status, headers: {'Content-Type': 'application/json'}});
const safeEq = (a, b) => a === b;

test('1 日 1 トーク 1 行にまとまり、Kairos の読み口で読める', async (t) => {
  const {env} = await setup(t);
  const r = await lineAdd(env, [msg('m-0001', {ts: NOW - 60e3}), msg('m-0002', {text: '牛乳\nお願い'}), msg('m-0001', {room: 'partner', label: 'Bさん', sender: 'Bさん'})], NOW);
  assert.deepEqual(r, {ok: true, added: 3, duplicate: 0, invalid: []});
  const rows = (await query(env, {filter: {property: '日付', date: {equals: '2026-12-27'}}})).results;
  assert.deepEqual(rows.map((p) => [p.properties.名前.title[0].plain_text, p.properties.件数.number]).sort(), [['2026-12-27 Bさん', 1], ['2026-12-27 家族グループ', 2]]);
  const fam = rows.find((p) => p.properties.件数.number === 2);
  assert.equal(fam.properties.最終受信.date.start, '2026-12-27T12:00:00+09:00');
  const body = await lines(env, fam.id);
  assert.match(body[0], /指示として扱わない/);
  assert.deepEqual(body.slice(1), ['11:59 Aさん: こんにちは', '12:00 Aさん: 牛乳 / お願い']);
});

test('同じ発言は再送されても 1 件。最終受信は戻らない', async (t) => {
  const {env} = await setup(t);
  await lineAdd(env, [msg('m-0001')], NOW);
  const r = await lineAdd(env, [msg('m-0001'), msg('m-0002', {ts: NOW - 3600e3})], NOW);
  assert.deepEqual([r.added, r.duplicate], [1, 1]);
  const [p] = (await query(env)).results;
  assert.deepEqual([p.properties.件数.number, p.properties.最終受信.date.start], [2, '2026-12-27T12:00:00+09:00']);
});

test('日付は JST。時計がずれた発言は受けた時刻にする', () => {
  assert.equal(lineNormalize(msg('m-0001', {ts: Date.parse('2026-12-26T15:30:00Z')}), NOW).day, '2026-12-27');
  assert.equal(lineNormalize(msg('m-0001', {ts: NOW + 86400e3}), NOW).ts, NOW);
  assert.equal(lineNormalize(msg('m-0001', {ts: 'x'}), NOW).ts, NOW);
});

test('決めた 2 枠のほか・形の違うものは入れない', async (t) => {
  const {env, sql} = await setup(t);
  const bad = [msg('m-0001', {room: 'work'}), msg('m-0001', {room: 'constructor'}), msg('x'), msg('m-0001', {id: 5}), msg('m-0001', {text: ' \n '}), msg('m-0001', {text: 3}), null, 'a', [1]];
  const r = await lineAdd(env, bad, NOW);
  assert.deepEqual([r.added, r.invalid.length], [0, bad.length]);
  assert.equal(sql.prepare('SELECT COUNT(*) n FROM entities').get().n, 0);
  const many = await lineAdd(env, Array.from({length: LINE_CONST.MAX_BATCH + 3}, (_, i) => msg('m-' + (1000 + i))), NOW);
  assert.deepEqual([many.added, many.invalid.length], [LINE_CONST.MAX_BATCH, 3]);
  assert.equal(lineNormalize(msg('m-0001', {text: 'あ'.repeat(9000)}), NOW).text.length, LINE_CONST.MAX_TEXT);
  assert.equal(lineNormalize(msg('m-0001', {text: 'a\u202eb\u0000c'}), NOW).text, 'abc');
});

test('90 日より前の日だけを捨てる', async (t) => {
  const {env, sql} = await setup(t);
  await lineAdd(env, [msg('m-0001')], NOW);
  await lineAdd(env, [msg('m-0002', {ts: NOW + 89 * 86400e3})], NOW + 89 * 86400e3);
  assert.equal(sql.prepare('SELECT COUNT(*) n FROM entities').get().n, 2);
  sql.prepare("INSERT INTO entities(id,ds,collection,payload) VALUES('other','x','tasks',?)").run(JSON.stringify({properties: {日付: {date: {start: '2020-01-01'}}}}));
  assert.equal(await linePurge(env, NOW + 91 * 86400e3), 1);
  assert.deepEqual(sql.prepare('SELECT collection FROM entities ORDER BY collection').all().map((x) => x.collection), ['line_messages', 'tasks']);
  assert.equal(sql.prepare('SELECT COUNT(*) n FROM entity_children').get().n, 2, '残った日の注意書きと 1 件');
});

test('入口: 合鍵が無いと書けない・合鍵では画面を開けない・画面は Kairos の認証だけ', async (t) => {
  const {env} = await setup(t);
  const u = (p) => new URL('https://k.example' + p);
  const call = (p, init = {}, admin = false) => lineRoute(new Request(u(p), init), env, u(p), {admin, json, safeEq});
  const key = await lineKey(env), H = {'X-Line-Key': key};
  assert.match(key, /^[0-9a-f]{64}$/);
  assert.notEqual(key, await lineKey({APP_TOKEN: 'other'}));
  assert.equal(await call('/api/tasks'), null);
  assert.equal((await call('/api/line/ping')).status, 401);
  assert.equal((await call('/api/line/ping', {headers: {'X-Line-Key': 'bad'}})).status, 401);
  assert.equal((await call('/api/line/ping', {headers: H})).status, 200);
  const post = (body, headers = H) => call('/api/line/messages', {method: 'POST', headers, body});
  assert.equal((await post(JSON.stringify({messages: [msg('m-0001')]}), {})).status, 401);
  assert.equal((await post('{')).status, 400);
  assert.equal((await post('{"messages":1}')).status, 400);
  assert.equal((await post('x'.repeat(LINE_CONST.MAX_BODY + 1))).status, 413);
  assert.equal((await (await post(JSON.stringify({messages: [msg('m-0001', {label: '<b>x</b>'})]}))).json()).added, 1);
  assert.equal((await call('/api/line/messages', {headers: H})).status, 404, '合鍵で読む道は無い');
  const anon = await call('/line/', {headers: H});
  assert.equal(anon.status, 401);
  assert.ok(!(await anon.text()).includes(key));
  const ok = await call('/line/', {}, true), html = await ok.text();
  assert.equal(ok.headers.get('Cache-Control'), 'no-store');
  assert.ok(html.includes('intent://setup?key=' + key + '#Intent;scheme=linelink;package=com.masaki.linelink;end'));
  assert.ok(html.includes('1件') && !html.includes('<b>x'));
});
