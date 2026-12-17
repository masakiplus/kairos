import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import assert from 'node:assert/strict';
import {initD1, d1Notion} from '../src/d1.js';

// ブロックの「この後ろに挿入 (after)」と「削除 (DELETE /blocks/:id)」。location-sync が日報の節を差し替えるのに使う。
function setup(t) {
  const sql = new DatabaseSync(':memory:'); t.after(() => sql.close());
  const DB = {
    prepare(query) {
      let args = [];
      return { sel: /^\s*select/i.test(query),
        bind(...v) { args = v; return this; },
        async run() { return sql.prepare(query).run(...args); },
        async all() { return {results: sql.prepare(query).all(...args)}; },
        async first() { return sql.prepare(query).get(...args) ?? null; },
      };
    },
    async batch(stmts) { const out = []; for (const s of stmts) out.push(await (s.sel ? s.all() : s.run())); return out; },
  };
  const env = {DB, TASKS_DATA_SOURCE_ID: 'd'.repeat(32), KAIROS_ORIGIN: 'https://kairos.test', NOTION_TOKEN: 'x', APP_TOKEN: 'y'};
  return {sql, env};
}
const para = (s) => ({type: 'paragraph', paragraph: {rich_text: [{text: {content: s}}]}});
const texts = (r) => r.results.map(b => b.paragraph.rich_text[0].plain_text);

async function page(t) {
  const {sql, env} = setup(t);
  await initD1(env);
  const ds = 'e'.repeat(32);
  sql.prepare('INSERT INTO entity_schemas VALUES(?,?,?)').run(ds, 'sessions', JSON.stringify({object: 'data_source', properties: {名前: {id: 'title', type: 'title'}}}));
  const p = await d1Notion(env, '/pages', {method: 'POST', body: JSON.stringify({parent: {data_source_id: ds}, properties: {名前: {title: [{text: {content: 'P'}}]}}})});
  return {env, sql, id: p.id};
}

test('after: 指定ブロックの直後に入り、後ろの順番はずれない', async t => {
  const {env, id} = await page(t);
  const path = '/blocks/' + id + '/children';
  await d1Notion(env, path, {method: 'PATCH', body: JSON.stringify({children: [para('a'), para('b'), para('c')]})});
  const kids = await d1Notion(env, path);
  const r = await d1Notion(env, path, {method: 'PATCH', body: JSON.stringify({children: [para('x'), para('y')], after: kids.results[0].id})});
  assert.equal(r.results.length, 2);
  assert.deepEqual(texts(await d1Notion(env, path)), ['a', 'x', 'y', 'b', 'c']);
  // 連続挿入 (返ってきた最後の id を次の after に使う)
  await d1Notion(env, path, {method: 'PATCH', body: JSON.stringify({children: [para('z')], after: r.results[1].id})});
  assert.deepEqual(texts(await d1Notion(env, path)), ['a', 'x', 'y', 'z', 'b', 'c']);
});

test('after: 無い id は失敗し、何も入らない', async t => {
  const {env, id} = await page(t);
  const path = '/blocks/' + id + '/children';
  await d1Notion(env, path, {method: 'PATCH', body: JSON.stringify({children: [para('a')]})});
  await assert.rejects(d1Notion(env, path, {method: 'PATCH', body: JSON.stringify({children: [para('x')], after: 'f'.repeat(32)})}), /after block not found/);
  assert.deepEqual(texts(await d1Notion(env, path)), ['a']);
});

function positions(sql, id) {
  return sql.prepare('SELECT position, json_extract(payload,\'$.paragraph.rich_text[0].plain_text\') t FROM entity_children WHERE parent_id=? ORDER BY position,id').all(id.replace(/-/g, ''));
}

test('末尾追記: position に欠番があっても最後に入り、連続追記で重ならない', async t => {
  const {env, sql, id} = await page(t);
  const path = '/blocks/' + id + '/children';
  await d1Notion(env, path, {method: 'PATCH', body: JSON.stringify({children: [para('a'), para('b'), para('c'), para('d')]})});
  const kids = await d1Notion(env, path);
  await d1Notion(env, '/blocks/' + kids.results[1].id, {method: 'DELETE'});
  await d1Notion(env, '/blocks/' + kids.results[2].id, {method: 'DELETE'});
  // 残る a,d の position は 0 と 3。件数は 2 なので、件数で足すと 2 に入り d より前になる。
  const before = positions(sql, id);
  assert.deepEqual(before.map(r => r.t), ['a', 'd']);
  assert.ok(before[1].position > before.length, '欠番がある');
  await d1Notion(env, path, {method: 'PATCH', body: JSON.stringify({children: [para('e'), para('f')]})});
  await d1Notion(env, path, {method: 'PATCH', body: JSON.stringify({children: [para('g')]})});
  await d1Notion(env, path, {method: 'PATCH', body: JSON.stringify({children: [{type: 'toggle', toggle: {rich_text: [{text: {content: 'T'}}], children: [para('kid')]}}]})});
  const got = await d1Notion(env, path);
  assert.deepEqual(got.results.slice(0, 5).map(b => b.paragraph.rich_text[0].plain_text), ['a', 'd', 'e', 'f', 'g']);
  assert.equal(got.results.at(-1).type, 'toggle');
  const rows = positions(sql, id);
  assert.deepEqual(rows.map(r => r.position), [...new Set(rows.map(r => r.position))].sort((x, y) => x - y));
  assert.equal(new Set(rows.map(r => r.position)).size, rows.length);
  assert.ok(rows.every((r, i) => i === 0 || r.position > rows[i - 1].position));
  assert.ok(rows.at(-1).position > before.at(-1).position);
  const toggle = (await d1Notion(env, path)).results.at(-1);
  const nested = await d1Notion(env, '/blocks/' + toggle.id + '/children');
  assert.equal(nested.results[0].paragraph.rich_text[0].plain_text, 'kid');
  assert.equal(sql.prepare('SELECT position FROM entity_children WHERE id=?').get(nested.results[0].id.replace(/-/g, '')).position, 0);
});

test('同時追記: 欠番があっても末尾に並び、position は重ならない', async t => {
  const {env, sql, id} = await page(t);
  const path = '/blocks/' + id + '/children';
  await d1Notion(env, path, {method: 'PATCH', body: JSON.stringify({children: [para('keep'), para('gap'), para('tail')]})});
  const kids = await d1Notion(env, path);
  await d1Notion(env, '/blocks/' + kids.results[1].id, {method: 'DELETE'});
  const tailPos = positions(sql, id).at(-1).position;
  // 両方の追記が batch に入るまで書き込ませない。件数や MAX を batch の前に読む実装だと、ここで同じ position を掴む。
  // そのあと batch は1つずつ走らせる（D1 の batch は1トランザクション）。
  const orig = env.DB.batch.bind(env.DB);
  let arrived = 0, open;
  const gate = new Promise(r => { open = r; });
  let chain = Promise.resolve();
  env.DB.batch = (stmts) => (async () => {
    arrived += 1;
    if (arrived === 2) open();
    await gate;
    let release;
    const turn = new Promise(r => { release = r; });
    const prev = chain;
    chain = turn;
    await prev;
    try { return await orig(stmts); }
    finally { release(); }
  })();
  const add = (xs) => d1Notion(env, path, {method: 'PATCH', body: JSON.stringify({children: xs.map(para)})});
  await Promise.all([add(['A1', 'A2', 'A3']), add(['B1', 'B2'])]);
  const got = texts(await d1Notion(env, path));
  assert.deepEqual(got.slice(0, 2), ['keep', 'tail']);
  const rest = got.slice(2);
  const a = rest.indexOf('A1'), b = rest.indexOf('B1');
  assert.deepEqual(rest.slice(a, a + 3), ['A1', 'A2', 'A3']);
  assert.deepEqual(rest.slice(b, b + 2), ['B1', 'B2']);
  assert.ok(a + 3 <= b || b + 2 <= a, '同時の2追記は混ざらず、どちらかが先に末尾へ並ぶ');
  const pos = positions(sql, id);
  assert.equal(new Set(pos.map(r => r.position)).size, pos.length);
  assert.ok(pos.filter(r => r.t !== 'keep' && r.t !== 'tail').every(r => r.position > tailPos));
});

test('節の差し替え: 欠番があっても after は直後に入り、その後の末尾追記は最後', async t => {
  const {env, sql, id} = await page(t);
  const path = '/blocks/' + id + '/children';
  await d1Notion(env, path, {method: 'PATCH', body: JSON.stringify({children: [para('S1'), para('old1'), para('old2'), para('S2'), para('keep')]})});
  const kids = await d1Notion(env, path);
  await d1Notion(env, '/blocks/' + kids.results[1].id, {method: 'DELETE'});
  await d1Notion(env, '/blocks/' + kids.results[2].id, {method: 'DELETE'});
  const anchor = (await d1Notion(env, path)).results[0];
  await d1Notion(env, path, {method: 'PATCH', body: JSON.stringify({children: [para('new1'), para('new2')], after: anchor.id})});
  assert.deepEqual(texts(await d1Notion(env, path)), ['S1', 'new1', 'new2', 'S2', 'keep']);
  await d1Notion(env, path, {method: 'PATCH', body: JSON.stringify({children: [para('end')]})});
  assert.deepEqual(texts(await d1Notion(env, path)), ['S1', 'new1', 'new2', 'S2', 'keep', 'end']);
  const pos = positions(sql, id);
  assert.equal(new Set(pos.map(r => r.position)).size, pos.length);
  assert.equal(pos.at(-1).t, 'end');
  assert.ok(pos.at(-1).position > pos.at(-2).position);
});

test('DELETE /blocks/:id: 子ごと消え、親の更新時刻が進む。無い id は失敗', async t => {
  const {env, sql, id} = await page(t);
  const path = '/blocks/' + id + '/children';
  await d1Notion(env, path, {method: 'PATCH', body: JSON.stringify({children: [para('a'), {type: 'toggle', toggle: {rich_text: [{text: {content: 't'}}], children: [para('kid')]}}, para('c')]})});
  const kids = await d1Notion(env, path);
  const toggle = kids.results[1];
  const before = sql.prepare('SELECT count(*) n FROM entity_children').get().n;
  const out = await d1Notion(env, '/blocks/' + toggle.id, {method: 'DELETE'});
  assert.equal(out.archived, true);
  assert.equal(sql.prepare('SELECT count(*) n FROM entity_children').get().n, before - 2);
  const left = await d1Notion(env, path);
  assert.deepEqual(left.results.map(b => b.type), ['paragraph', 'paragraph']);
  await assert.rejects(d1Notion(env, '/blocks/' + toggle.id, {method: 'DELETE'}), /block not found/);
});
