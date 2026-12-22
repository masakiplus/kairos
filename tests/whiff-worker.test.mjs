import { readFileSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { initD1 } from '../src/d1.js';

const src = (name) => readFileSync(new URL('../src/' + name, import.meta.url), 'utf8');
const bundle = () =>
  src('lab.js') + '\n' + src('whiff.js').replace(/^export /gm, '') + '\n' +
  src('d1.js').replace(/^import .*;$/gm, '') + '\n' + src('knowledge.js').replace(/^import .*;$/gm, '').replace(/^export /gm, '') + '\n' +
  src('icons.js').replaceAll('export const ', 'const ') + '\n' + src('launches.js').replace(/^export /gm, '') + '\n' +
  ['APP_HTML', 'SW_JS', 'MANIFEST'].map((name, i) => 'const ' + name + '=' + JSON.stringify(src(['app.html', 'sw.txt', 'manifest.webmanifest'][i])) + ';').join('\n') + '\n' +
  'const {isMcpPath,mcpRoute}=(()=>{' + src('mcp.js').replace(/^export /gm, '') + '\nreturn {isMcpPath,mcpRoute};})();\n' +
  src('index.js').replace(/^import .*\n/gm, '');

test('実 Worker: 画面一覧は残し、?ai=1 と 🤖 は同日着手と本人の手番を止める', async () => {
  const ds = 'd'.repeat(32);
  const plain = 'a'.repeat(32), touched = 'b'.repeat(32), human = 'c'.repeat(32), parent = 'e'.repeat(32), child = 'f'.repeat(32);
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true, compatibilityDate: '2026-09-01', d1Databases: ['DB'],
    bindings: { APP_TOKEN: 'test-only-token', DATA_BACKEND: 'd1', TASKS_DATA_SOURCE_ID: ds },
    script: bundle(),
  }));
  try {
    const db = await mf.getD1Database('DB');
    await initD1({ DB: db });
    await db.prepare('INSERT INTO entity_schemas VALUES(?,?,?)').bind(ds, 'tasks', JSON.stringify({
      properties: {
        名前: { type: 'title' }, 完了: { type: 'checkbox' }, ステータス: { type: 'status' },
        期日: { type: 'date' }, 開始日: { type: 'date' }, 実行環境: { type: 'multi_select', multi_select: { options: [] } },
        担当: { type: 'select', select: { options: [] } }, サブアイテム: { type: 'relation' }, 親アイテム: { type: 'relation' },
        AI処理開始: { type: 'date' }, AI処理種別: { type: 'select', select: { options: [{ name: '実行' }, { name: '更新' }] } },
        AIセッション: { type: 'url' },
      },
    })).run();
    const today = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
    const row = (id, props) => db.prepare('INSERT INTO entities(id,ds,collection,payload) VALUES(?,?,?,?)').bind(id, ds, 'tasks', JSON.stringify({
      id, parent: { type: 'data_source_id', data_source_id: ds },
      properties: { 完了: { type: 'checkbox', checkbox: false }, 開始日: { type: 'date', date: { start: today } }, 期日: { type: 'date', date: { start: today } }, ステータス: { type: 'status', status: { name: '未着手' } }, ...props },
    })).run();
    await row(plain, { 名前: { type: 'title', title: [{ plain_text: '普通のタスク' }] } });
    await row(touched, { 名前: { type: 'title', title: [{ plain_text: '今日触った' }] } });
    await row(human, { 名前: { type: 'title', title: [{ plain_text: '人対応のまま' }] }, ステータス: { type: 'status', status: { name: '人対応' } } });
    await row(parent, { 名前: { type: 'title', title: [{ plain_text: '親' }] }, サブアイテム: { type: 'relation', relation: [{ id: child }] } });
    await row(child, { 名前: { type: 'title', title: [{ plain_text: '②本人確認' }] }, ステータス: { type: 'status', status: { name: '人対応' } }, 親アイテム: { type: 'relation', relation: [{ id: parent }] } });
    await db.prepare('INSERT INTO entity_links VALUES(?,?,?)').bind(parent, 'サブアイテム', child).run();
    await db.prepare('INSERT INTO entity_links VALUES(?,?,?)').bind(child, '親アイテム', parent).run();
    await db.prepare('INSERT INTO entity_body_edits VALUES(?,?)').bind(touched, new Date().toISOString()).run();
    await db.prepare('INSERT INTO task_human_snap VALUES(?,?,?,?,?)').bind(human, new Date().toISOString(), today, '', null).run();

    const api = async (path, method = 'GET') => {
      const response = await mf.dispatchFetch('https://kairos.test' + path, { method, headers: { Authorization: 'Bearer test-only-token', 'Content-Type': 'application/json' } });
      return { status: response.status, data: await response.json() };
    };

    const ui = await api('/api/tasks?view=today');
    assert.equal(ui.status, 200);
    const names = ui.data.tasks.map((t) => t.name);
    assert.ok(names.includes('普通のタスク'));
    assert.ok(names.includes('今日触った'), '画面の一覧からは外さない');
    assert.ok(names.includes('人対応のまま'), '画面の一覧からは外さない');
    assert.equal(ui.data.tasks.find((t) => t.name === '今日触った').touchedToday, true);
    assert.equal(ui.data.tasks.find((t) => t.name === '人対応のまま').userTurn, true);

    const ai = await api('/api/tasks?view=today&ai=1');
    const aiNames = ai.data.tasks.map((t) => t.name);
    assert.ok(aiNames.includes('普通のタスク'));
    assert.equal(aiNames.includes('今日触った'), false);
    assert.equal(aiNames.includes('人対応のまま'), false);
    assert.equal(aiNames.includes('親'), false, '先頭の未完了の子が人対応');

    const launchOk = await api('/api/tasks/' + plain + '/ai?mode=run', 'POST');
    assert.equal(launchOk.status, 200);
    assert.ok(launchOk.data.task.aiSince);

    const launchTouched = await api('/api/tasks/' + touched + '/ai?mode=run', 'POST');
    assert.equal(launchTouched.status, 409);
    assert.match(launchTouched.data.error, /着手済み/);

    const launchHuman = await api('/api/tasks/' + human + '/ai?mode=run', 'POST');
    assert.equal(launchHuman.status, 409);
    assert.match(launchHuman.data.error, /本人の手番/);

    const launchChild = await api('/api/tasks/' + parent + '/ai?mode=run', 'POST');
    assert.equal(launchChild.status, 409);
    assert.equal(launchChild.data.error, '本人の手番: ②本人確認');

    // 2026-12-23: 🤖 で渡された当の AI は始められ、別のチャットの重ね開きは止まる
    const s1 = 'https://claude.ai/chat/one', s2 = 'https://claude.ai/chat/two';
    const begin = (id, session) => api('/api/tasks/' + id + '/whiff?begin=1&session=' + encodeURIComponent(session));
    assert.equal((await begin(touched, s1)).data.ok, false, '渡していなければ従来どおり止まる');
    assert.equal((await api('/api/tasks/' + plain + '/whiff')).data.ok, false, 'begin でなければ従来どおり');
    assert.equal((await begin(plain, s1)).data.ok, true, '押した打刻で自分が弾かれない');
    const saved = await mf.dispatchFetch('https://kairos.test/api/data/pages/' + plain, { method: 'PATCH', headers: { Authorization: 'Bearer test-only-token', 'Content-Type': 'application/json' }, body: JSON.stringify({ properties: { AIセッション: { url: s1 } } }) });
    assert.equal(saved.status, 200);
    assert.equal((await begin(plain, s1)).data.ok, true, '同じチャットの呼び直し');
    assert.equal((await begin(plain, s2)).data.ok, false, '別のチャットは止まる');
    for (const id of [touched, parent]) {
      assert.equal((await api('/api/tasks/' + id + '/ai?mode=run&force=1', 'POST')).status, 200, '「それでも進める」');
      assert.equal((await begin(id, s1)).data.ok, true);
    }

    const due = await api('/api/tasks/' + human + '/due?date=2099-01-01', 'POST');
    assert.equal(due.status, 200);
    const relaunch = await api('/api/tasks/' + human + '/ai?mode=run', 'POST');
    assert.equal(relaunch.status, 200, '期日を変えたら再起動できる');
  } finally {
    await mf.dispose();
  }
});
