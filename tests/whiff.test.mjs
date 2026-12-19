import { readFileSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  whiffJstDay as jstDay, touchedToday, firstOpenChild, childrenSig, userTurnGuard,
  skipMessage, filterAiCandidates, deprioritizeAiSkip, attachWhiff, guardLaunch, recordHumanSnap,
} from '../src/whiff.js';

const today = '2026-12-19';

test('JST の日付境界: 15:00Z は翌日、14:59Z は当日のまま', () => {
  assert.equal(jstDay('2026-12-18T14:59:59.000Z'), '2026-12-18');
  assert.equal(jstDay('2026-12-18T15:00:00.000Z'), '2026-12-19');
  assert.equal(jstDay('2026-12-19T14:59:59.000Z'), '2026-12-19');
  assert.equal(jstDay('2026-12-19T15:00:00.000Z'), '2026-12-20');
  assert.equal(jstDay(null), null);
});

test('Check A: 本文・AI処理開始・当日打刻のどれかがあれば touchedToday', () => {
  assert.equal(touchedToday({ aiSince: '2026-12-19T01:00:00.000Z' }, today), true);
  assert.equal(touchedToday({ bodyEdited: '2026-12-18T15:00:00.000Z' }, today), true, 'JST 0時ちょうどは当日');
  assert.equal(touchedToday({ bodyEdited: '2026-12-18T14:59:59.000Z' }, today), false, 'JST 前日 23:59 は当日ではない');
  assert.equal(touchedToday({ launchedToday: true }, today), true);
  assert.equal(touchedToday({ aiSince: '2026-12-18T01:00:00.000Z', bodyEdited: '2026-12-17T20:00:00.000Z' }, today), false);
  assert.equal(touchedToday({}, today), false);
});

test('Check B: 先頭の未完了の子が人対応なら、その子の名前で止める', () => {
  const kids = [
    { id: 'a', name: '①出荷', done: true, status: '完了' },
    { id: 'b', name: '②確認', done: false, status: '人対応' },
    { id: 'c', name: '③撮影', done: false, status: '未着手' },
  ];
  assert.equal(firstOpenChild(kids).name, '②確認');
  const g = userTurnGuard({ status: '進行中', due: '2026-12-20', children: kids, snap: null });
  assert.equal(g.block, true);
  assert.equal(g.message, '本人の手番: ②確認');
});

test('Check B: 先頭の未完了の子が人対応でなければ通す', () => {
  const kids = [
    { id: 'a', name: '①出荷', done: true, status: '完了' },
    { id: 'b', name: '②実装', done: false, status: '未着手' },
    { id: 'c', name: '③確認', done: false, status: '人対応' },
  ];
  const g = userTurnGuard({ status: '進行中', due: null, children: kids, snap: null });
  assert.equal(g.block, false);
});

test('Check B: 人対応のまま本文・子・期日が変わっていなければ止める', () => {
  const children = [{ id: 'c1', name: '子', done: false, status: '未着手', edited: 't1' }];
  const snap = { due: '2026-12-20', body: '2026-12-18T01:00:00.000Z', children: childrenSig(children) };
  const blocked = userTurnGuard({ status: '人対応', due: '2026-12-20', bodyEdited: '2026-12-18T01:00:00.000Z', children, snap });
  assert.equal(blocked.block, true);
  assert.match(blocked.message, /本人の手番/);
  assert.equal(userTurnGuard({ status: '人対応', due: '2026-12-20', bodyEdited: '2026-12-18T01:00:00.000Z', children, snap: null }).block, true, '控えが無い既存の人対応も止める');
});

test('Check B: 本文・子・期日のどれかが変われば再開できる', () => {
  const children = [{ id: 'c1', name: '子', done: false, status: '未着手', edited: 't1' }];
  const snap = { due: '2026-12-20', body: 'b1', children: childrenSig(children) };
  assert.equal(userTurnGuard({ status: '人対応', due: '2026-12-20', bodyEdited: 'b2', children, snap }).block, false, '本文');
  assert.equal(userTurnGuard({ status: '人対応', due: '2026-12-21', bodyEdited: 'b1', children, snap }).block, false, '期日');
  const added = [...children, { id: 'c2', name: '足した子', done: false, status: '未着手', edited: 't2' }];
  assert.equal(userTurnGuard({ status: '人対応', due: '2026-12-20', bodyEdited: 'b1', children: added, snap }).block, false, '子の追加');
  const done = [{ ...children[0], done: true, status: '完了' }];
  assert.equal(userTurnGuard({ status: '人対応', due: '2026-12-20', bodyEdited: 'b1', children: done, snap }).block, false, '子の完了');
  const updated = [{ ...children[0], status: '進行中', edited: 't9' }];
  assert.equal(userTurnGuard({ status: '人対応', due: '2026-12-20', bodyEdited: 'b1', children: updated, snap }).block, false, '子の更新');
});

test('通常の未着手・進行中は通す', () => {
  assert.equal(userTurnGuard({ status: '未着手', due: today, children: [], snap: null }).block, false);
  assert.equal(userTurnGuard({ status: '進行中', due: today, children: [], snap: null }).block, false);
  assert.equal(skipMessage({ touched: false, turn: { block: false } }), null);
  assert.equal(skipMessage({ touched: true, turn: { block: false } }), '今日は別のセッションが着手済み');
});

test('候補の除外と後ろ回し。画面用の配列は元の件数を保てる', () => {
  const tasks = [
    { id: '1', aiSkip: false },
    { id: '2', aiSkip: true },
    { id: '3', aiSkip: false },
  ];
  assert.deepEqual(filterAiCandidates(tasks).map((t) => t.id), ['1', '3']);
  assert.deepEqual(deprioritizeAiSkip(tasks).map((t) => t.id), ['1', '3', '2']);
  assert.equal(tasks.length, 3);
});

test('D1 まとめて読み: 一覧に印を付け、N+1 にしない', async (t) => {
  const { DatabaseSync } = await import('node:sqlite');
  const sql = new DatabaseSync(':memory:');
  t.after(() => sql.close());
  const DB = {
    prepare(query) {
      let args = [];
      return {
        bind(...v) { args = v; return this; },
        async run() { return sql.prepare(query).run(...args); },
        async all() { return { results: sql.prepare(query).all(...args) }; },
        async first() { return sql.prepare(query).get(...args) || null; },
      };
    },
    async batch(stmts) { for (const s of stmts) await s.run(); },
  };
  sql.exec(`CREATE TABLE entities(id TEXT PRIMARY KEY, payload TEXT NOT NULL);
    CREATE TABLE entity_body_edits(id TEXT PRIMARY KEY, edited TEXT NOT NULL);
    CREATE TABLE task_human_snap(id TEXT PRIMARY KEY, at TEXT NOT NULL, due TEXT, children TEXT NOT NULL, body TEXT);
    CREATE TABLE launch_log(ts TEXT, day TEXT, task_id TEXT, entry TEXT, repo TEXT, mode TEXT, resume INTEGER, device TEXT, rule TEXT);`);
  const parent = 'a'.repeat(32), child = 'b'.repeat(32), plain = 'c'.repeat(32);
  const page = (id, props) => JSON.stringify({ id, last_edited_time: '2026-12-19T01:00:00.000Z', properties: props });
  sql.prepare('INSERT INTO entities VALUES(?,?)').run(parent, page(parent, {
    名前: { title: [{ plain_text: '親' }] }, 完了: { checkbox: false }, ステータス: { status: { name: '進行中' } },
    期日: { date: { start: '2026-12-20' } }, サブアイテム: { relation: [{ id: child }] },
  }));
  sql.prepare('INSERT INTO entities VALUES(?,?)').run(child, page(child, {
    名前: { title: [{ plain_text: '②本人確認' }] }, 完了: { checkbox: false }, ステータス: { status: { name: '人対応' } },
  }));
  sql.prepare('INSERT INTO entities VALUES(?,?)').run(plain, page(plain, {
    名前: { title: [{ plain_text: '普通' }] }, 完了: { checkbox: false }, ステータス: { status: { name: '未着手' } },
  }));
  sql.prepare('INSERT INTO entity_body_edits VALUES(?,?)').run(plain, '2026-12-18T15:00:00.000Z');
  const tasks = [
    { id: parent, status: '進行中', due: '2026-12-20', childIds: [child], aiSince: null },
    { id: plain, status: '未着手', due: null, childIds: [], aiSince: null },
  ];
  await attachWhiff({ DB }, tasks, today);
  assert.equal(tasks[0].userTurn, true);
  assert.equal(tasks[0].whiffMessage, '本人の手番: ②本人確認');
  assert.equal(tasks[0].aiSkip, true);
  assert.equal(tasks[1].touchedToday, true);
  assert.equal(tasks[1].aiSkip, true);
  const gate = await guardLaunch({ DB }, tasks[0], { today });
  assert.equal(gate.ok, false);
  assert.equal(gate.error, '本人の手番: ②本人確認');
});

test('D1: 人対応の控えを書き、期日変更でガードが外れる', async (t) => {
  const { DatabaseSync } = await import('node:sqlite');
  const sql = new DatabaseSync(':memory:');
  t.after(() => sql.close());
  const DB = {
    prepare(query) {
      let args = [];
      return {
        bind(...v) { args = v; return this; },
        async run() { return sql.prepare(query).run(...args); },
        async all() { return { results: sql.prepare(query).all(...args) }; },
        async first() { return sql.prepare(query).get(...args) || null; },
      };
    },
  };
  sql.exec(`CREATE TABLE entities(id TEXT PRIMARY KEY, payload TEXT NOT NULL);
    CREATE TABLE entity_body_edits(id TEXT PRIMARY KEY, edited TEXT NOT NULL);
    CREATE TABLE task_human_snap(id TEXT PRIMARY KEY, at TEXT NOT NULL, due TEXT, children TEXT NOT NULL, body TEXT);
    CREATE TABLE launch_log(ts TEXT, day TEXT, task_id TEXT, entry TEXT);`);
  const id = 'd'.repeat(32);
  const payload = (due) => JSON.stringify({
    id, last_edited_time: '2026-12-19T02:00:00.000Z',
    properties: { 名前: { title: [{ plain_text: '待ち' }] }, 完了: { checkbox: false }, ステータス: { status: { name: '人対応' } }, 期日: { date: { start: due } }, サブアイテム: { relation: [] } },
  });
  sql.prepare('INSERT INTO entities VALUES(?,?)').run(id, payload('2026-12-20'));
  await recordHumanSnap({ DB }, id);
  const blocked = await guardLaunch({ DB }, { id, status: '人対応', due: '2026-12-20', childIds: [], aiSince: null }, { today });
  assert.equal(blocked.ok, false);
  sql.prepare('UPDATE entities SET payload=? WHERE id=?').run(payload('2026-12-22'), id);
  const opened = await guardLaunch({ DB }, { id, status: '人対応', due: '2026-12-22', childIds: [], aiSince: null }, { today });
  assert.equal(opened.ok, true);
});

test('Worker と MCP が同じ判定を見る', () => {
  const idx = readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
  const mcp = readFileSync(new URL('../src/mcp.js', import.meta.url), 'utf8');
  const html = readFileSync(new URL('../src/app.html', import.meta.url), 'utf8');
  assert.match(idx, /guardLaunch/);
  assert.match(idx, /\/whiff/);
  assert.match(idx, /ai.*===.*"1"/);
  assert.match(mcp, /\/whiff/);
  assert.match(mcp, /skip_ai/);
  assert.match(html, /whiffBlock/);
});
