import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import assert from 'node:assert/strict';
import {sheetLogAdd, sheetLogList, sheetLogReport, sheetLogRoute, sheetLogProblem} from '../src/sheetlog.js';

function env(t) {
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
  return {DB, APP_TOKEN: 'test-app-token'};
}
const json = (o, status = 200) => new Response(JSON.stringify(o), {status, headers: {'Content-Type': 'application/json'}});
const row = (id, o = {}) => ({id, child: 'c1', subject: 'sansu', date: '2026-11-17', material: 'm-' + id, source: 'daddy', origin: 'manual', ok: [], miss: [], skip: [], correct: 8, total: 10, status: 'graded', ...o});

test('sheet_log: 追加・同じ id は足さない・force で上書き', async t => {
  const e = env(t);
  let r = await sheetLogAdd(e, [row('aaa111'), row('bbb222'), row('aaa111')]);
  assert.deepEqual([r.added, r.duplicate, r.invalid.length], [2, 1, 0]);
  r = await sheetLogAdd(e, [row('aaa111', {correct: 9})]);
  assert.deepEqual([r.added, r.duplicate], [0, 1]);
  assert.equal((await sheetLogList(e, {})).rows.find(x => x.id === 'aaa111').correct, 8);
  r = await sheetLogAdd(e, [row('aaa111', {correct: 9})], {force: true});
  assert.equal(r.updated, 1);
  assert.equal((await sheetLogList(e, {})).rows.find(x => x.id === 'aaa111').correct, 9);
});

test('sheet_log: 検査で弾く行と理由', async t => {
  assert.equal(sheetLogProblem(row('abc123', {total: 0})), 'correct/total');
  assert.equal(sheetLogProblem(row('abc123', {correct: 11})), 'correct/total');
  assert.equal(sheetLogProblem(row('abc123', {date: '2026-13-40'})), 'date');
  assert.equal(sheetLogProblem(row('abc123', {status: 'pending', note: ''})), 'note');
  assert.equal(sheetLogProblem(row('abc123', {status: 'pending', note: '未反映', total: 0, correct: 0})), null);
  assert.equal(sheetLogProblem(row('NOT-HEX')), 'id');
  const e = env(t);
  const r = await sheetLogAdd(e, [row('abc123', {child: ''}), row('def456')]);
  assert.deepEqual([r.added, r.invalid[0].reason], [1, 'child']);
});

test('sheet_log: 一覧の絞り込みと集計 (週別・partial と未反映は数えない)', async t => {
  const e = env(t);
  await sheetLogAdd(e, [
    row('a00001', {date: '2026-11-15', correct: 7, total: 10}),           // 日曜 → 11/9 週
    row('a00002', {date: '2026-11-17', correct: 9, total: 10, skip: ['x']}), // 火曜 → 11/16 週
    row('a00003', {date: '2026-11-18', correct: 5, total: 5}),
    row('a00004', {date: '2026-11-18', partial: true, correct: 1, total: 4}),
    row('a00005', {date: '2026-11-19', status: 'pending', note: 'キー無し', correct: 0, total: 0}),
    row('b00001', {child: 'c2', subject: 'kanji', date: '2026-11-18', correct: 3, total: 4}),
  ]);
  assert.equal((await sheetLogList(e, {child: 'c1'})).count, 5);
  assert.equal((await sheetLogList(e, {child: 'c1', since: '2026-11-18'})).count, 3);
  assert.equal((await sheetLogList(e, {status: 'pending'})).rows[0].id, 'a00005');
  const w = await sheetLogReport(e, {child: 'c1', subject: 'sansu', weekly: true});
  assert.deepEqual(w.rows.map(x => [x.period, x.sheets, x.correct, x.total, x.skipped, x.rate]),
    [['2026-11-09', 1, 7, 10, 0, 70], ['2026-11-16', 2, 14, 15, 1, 93.3]]);
  const d = await sheetLogReport(e, {child: 'c2'});
  assert.deepEqual(d.rows.map(x => [x.subject, x.period, x.rate]), [['kanji', '2026-11-18', 75]]);
});

test('sheet_log: ルートは admin だけ・担当外は null', async t => {
  const e = env(t);
  const u = p => new URL('https://k.example' + p);
  assert.equal(await sheetLogRoute(new Request(u('/api/drill/state')), e, u('/api/drill/state'), {admin: true, json}), null);
  assert.equal((await sheetLogRoute(new Request(u('/api/sheet_log')), e, u('/api/sheet_log'), {admin: false, json})).status, 401);
  const post = new Request(u('/api/sheet_log'), {method: 'POST', body: JSON.stringify({entries: [row('cc33dd')]})});
  assert.equal((await (await sheetLogRoute(post, e, u('/api/sheet_log'), {admin: true, json})).json()).added, 1);
  const bad = new Request(u('/api/sheet_log'), {method: 'POST', body: '{}'});
  assert.equal((await sheetLogRoute(bad, e, u('/api/sheet_log'), {admin: true, json})).status, 400);
  const rep = await sheetLogRoute(new Request(u('/api/sheet_log/report?weekly=1')), e, u('/api/sheet_log/report?weekly=1'), {admin: true, json});
  assert.equal((await rep.json()).rows[0].period, '2026-11-16');
});
