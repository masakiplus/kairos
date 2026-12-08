import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import assert from 'node:assert/strict';
import {initD1, d1Notion, ensureSchemaProperties} from '../src/d1.js';
// 列の追加 (2026-12-09): drill_queue に 原本 (url) を冪等に足す

const DQ = 'dddd0000000040008000000000000001';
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
  const env = {DB, DATA_BACKEND: 'd1', TASKS_DATA_SOURCE_ID: 'd'.repeat(32), KAIROS_ORIGIN: 'https://kairos.test'};
  return {sql, env};
}
const schema = {object: 'data_source', id: DQ, title: [], properties: {
  名前: {id: 'title', name: '名前', type: 'title', title: {}},
  ドリル: {id: 'd', name: 'ドリル', type: 'select', select: {options: [{id: 's', name: 'sansu', color: 'blue'}]}},
  まちがい: {id: 'm', name: 'まちがい', type: 'rich_text', rich_text: {}},
}};

test('ensureSchemaProperties: drill_queue に 原本 を足し、2 回目は変えない', async t => {
  const {sql, env} = setup(t);
  await initD1(env);
  sql.prepare('INSERT INTO entity_schemas VALUES(?,?,?)').run(DQ, 'drill_queue', JSON.stringify(schema));
  await ensureSchemaProperties(env);
  const once = sql.prepare('SELECT payload FROM entity_schemas WHERE id=?').get(DQ).payload;
  const p = JSON.parse(once).properties;
  assert.equal(p.原本.type, 'url');
  assert.deepEqual(Object.keys(p), ['名前', 'ドリル', 'まちがい', '原本'], '既存の列はそのまま');
  await ensureSchemaProperties(env);
  assert.equal(sql.prepare('SELECT payload FROM entity_schemas WHERE id=?').get(DQ).payload, once, '2 回目は変えない');
});

test('drill_queue が無い環境では何もしない', async t => {
  const {sql, env} = setup(t);
  await initD1(env);
  await ensureSchemaProperties(env);
  assert.equal(sql.prepare("SELECT count(*) n FROM entity_schemas WHERE collection='drill_queue'").get().n, 0);
});

test('原本 の URL を書いて読める', async t => {
  const {sql, env} = setup(t);
  await initD1(env);
  sql.prepare('INSERT INTO entity_schemas VALUES(?,?,?)').run(DQ, 'drill_queue', JSON.stringify(schema));
  await ensureSchemaProperties(env);
  t.mock.method(globalThis, 'fetch', () => { throw new Error('Notion must not be called'); });
  const row = await d1Notion(env, '/pages', {method: 'POST', body: JSON.stringify({parent: {data_source_id: DQ}, properties: {
    名前: {title: [{text: {content: 'さや算数 12/8'}}]}, ドリル: {select: {name: 'sansu'}}, 原本: {url: 'https://drive.google.com/file/d/x/view'},
  }})});
  assert.equal(row.properties.原本.url, 'https://drive.google.com/file/d/x/view');
});
