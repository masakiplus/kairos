import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { initD1 } from '../src/d1.js';

// 📮 Duet に渡す (2026-12-22, docs/ai-handoff.md)。印を付ける → Duet の便が拾う (1 便だけが取れる) → 止まる操作で印が消える、を実 Worker で通す
const src = (name) => readFileSync(new URL('../src/' + name, import.meta.url), 'utf8');
const bundle = () =>
  src('lab.js') + '\n' + src('whiff.js').replace(/^export /gm, '') + '\n' +
  src('d1.js').replace(/^import .*;$/gm, '') + '\n' + src('knowledge.js').replace(/^import .*;$/gm, '').replace(/^export /gm, '') + '\n' +
  src('icons.js').replaceAll('export const ', 'const ') + '\n' +
  'const {classifyEntry,launchEntry,cloudRepo,launchAdd,launchRows,launchStamp}=(()=>{' + src('launches.js').replace(/^export /gm, '') + '\nreturn {classifyEntry,launchEntry,cloudRepo,launchAdd,launchRows,launchStamp};})();\n' +
  ['APP_HTML', 'SW_JS', 'MANIFEST'].map((name, i) => 'const ' + name + '=' + JSON.stringify(src(['app.html', 'sw.txt', 'manifest.webmanifest'][i])) + ';').join('\n') + '\n' +
  'const {isMcpPath,mcpRoute}=(()=>{' + src('mcp.js').replace(/^export /gm, '') + '\nreturn {isMcpPath,mcpRoute};})();\n' +
  src('index.js').replace(/^import .*\n/gm, '');
const ORIGIN = 'https://kairos.test', TOKEN = 'test-only-token', REDIRECT = 'https://claude.ai/api/mcp/auth_callback';
const b64u = (buf) => Buffer.from(buf).toString('base64url');
const ds = 'd'.repeat(32), hex = (c) => c.repeat(32);

async function world(run) {
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true, compatibilityDate: '2026-09-01', d1Databases: ['DB'],
    bindings: { APP_TOKEN: TOKEN, DATA_BACKEND: 'd1', TASKS_DATA_SOURCE_ID: ds }, script: bundle(),
  }));
  try {
    const db = await mf.getD1Database('DB');
    await initD1({ DB: db });
    // AI渡し先 などの 3 列はわざと入れない。最初の要求で propertyMigrations が足すことも確かめる
    await db.prepare('INSERT INTO entity_schemas VALUES(?,?,?)').bind(ds, 'tasks', JSON.stringify({ properties: {
      名前: { type: 'title' }, 完了: { type: 'checkbox' }, 完了日: { type: 'date' }, ステータス: { type: 'status', status: { options: ['未着手', '人対応', '進行中', '待ち', '完了', 'Mac待ち'].map((name) => ({ name })) } }, 説明: { type: 'rich_text' },
      期日: { type: 'date' }, 開始日: { type: 'date' }, 実行環境: { type: 'multi_select', multi_select: { options: [] } }, 担当: { type: 'select', select: { options: [] } },
      サブアイテム: { type: 'relation' }, 親アイテム: { type: 'relation' }, AI処理開始: { type: 'date' }, AI処理種別: { type: 'select', select: { options: [{ name: '実行' }, { name: '更新' }] } }, AIセッション: { type: 'url' },
    } })).run();
    const today = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
    const add = async (id, name, props = {}) => {
      await db.prepare('INSERT INTO entities(id,ds,collection,payload) VALUES(?,?,?,?)').bind(id, ds, 'tasks', JSON.stringify({ id, parent: { type: 'data_source_id', data_source_id: ds }, properties: {
        名前: { type: 'title', title: [{ plain_text: name }] }, 完了: { type: 'checkbox', checkbox: false }, 開始日: { type: 'date', date: { start: today } }, 期日: { type: 'date', date: { start: today } }, ステータス: { type: 'status', status: { name: '未着手' } }, ...props } })).run();
      await db.prepare('INSERT INTO entity_bodies VALUES(?,1)').bind(id).run();
    };
    const req = async (path, init = {}) => { const r = await mf.dispatchFetch(ORIGIN + path, init); return { status: r.status, text: await r.text(), res: r }; };
    const api = async (path, method = 'GET', body) => { const r = await req(path, { method, headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }); return { status: r.status, data: JSON.parse(r.text) }; };
    // MCP のトークン (mcp-worker.test.mjs と同じ手順)
    const client = JSON.parse((await req('/oauth/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ client_name: 'Claude', redirect_uris: [REDIRECT] }) })).text);
    const verifier = b64u(randomBytes(40)), challenge = b64u(createHash('sha256').update(verifier).digest());
    const q = new URLSearchParams({ response_type: 'code', client_id: client.client_id, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: 'S256', state: 's' });
    const areq = (await req('/authorize?' + q, { headers: { Cookie: 'tp=' + TOKEN } })).text.match(/name="areq" value="([^"]+)"/)[1];
    const ok = await mf.dispatchFetch(ORIGIN + '/authorize', { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: ORIGIN, Cookie: 'tp=' + TOKEN }, body: new URLSearchParams({ areq, decision: 'allow' }).toString() });
    const code = new URL(ok.headers.get('Location')).searchParams.get('code');
    const access = JSON.parse((await req('/oauth/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: client.client_id, redirect_uri: REDIRECT, code_verifier: verifier }).toString() })).text).access_token;
    const tool = async (name, args) => {
      const r = await req('/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + access }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
      const out = JSON.parse(r.text).result;
      return { isError: !!out.isError, text: out.content[0].text, data: out.isError ? null : JSON.parse(out.content[0].text) };
    };
    const queue = async () => (await tool('kairos_list_tasks', { view: 'duet' })).data.tasks.map((t) => t.name);
    const age = (id, prop, ms) => db.prepare(`UPDATE entities SET payload=json_set(payload,'$.properties."${prop}".date.start',?),revision=revision+1 WHERE id=?`).bind(new Date(Date.now() - ms).toISOString(), id).run()
      .then(() => db.prepare("UPDATE storage_control SET value=CAST(value AS INTEGER)+1 WHERE key='rev'").run()).then(() => new Promise((r) => setTimeout(r, 1100))); // スナップショットの 1 秒の使い回しを過ぎるまで待つ
    await run({ db, add, api, tool, queue, age });
  } finally { await mf.dispose(); }
}

test('Duet に渡す → 便が 1 つだけ取る → 終わると印が消える', async () => {
  await world(async ({ add, api, tool, queue }) => {
    const a = hex('a');
    await add(a, '渡すタスク', { ステータス: { type: 'status', status: { name: 'Mac待ち' } } });
    await add(hex('b'), '渡さないタスク');
    const r = await api(`/api/tasks/${a}/ai?mode=update&provider=duet&dev=web`, 'POST', { note: '  先に本文を直して  ' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.task.aiTo, 'Duet');
    assert.equal(r.data.task.aiNote, '先に本文を直して');
    assert.equal(r.data.task.aiMode, '更新');
    assert.equal(r.data.task.aiSince, null, '渡しただけでは処理中にしない');
    assert.equal(r.data.task.status, '進行中', 'Mac待ち は進行中へ');
    assert.deepEqual(await queue(), ['渡すタスク']);

    // ほかの便・まとめての候補からは外れ、画面には残る
    const today = (await api('/api/tasks?view=today')).data.tasks;
    assert.equal(today.find((t) => t.id === a).aiSkip, true);
    assert.equal((await api('/api/tasks?view=today&ai=1')).data.tasks.some((t) => t.id === a), false);

    // 同時に 3 便が来ても取れるのは 1 つ
    const got = await Promise.all([1, 2, 3].map(() => tool('kairos_begin', { id: a })));
    assert.equal(got.filter((x) => !x.isError).length, 1, got.map((x) => x.text.slice(0, 120)).join('\n'));
    const won = got.find((x) => !x.isError).data;
    assert.deepEqual([won.duet.種別, won.duet.追加の指示, won.duet.何回目], ['更新', '先に本文を直して', 1]);
    assert.ok(won.task['AI処理開始']);
    assert.match(got.find((x) => x.isError).text, /別の便/);
    assert.deepEqual(await queue(), [], '処理中は拾う一覧に出ない');
    assert.equal((await api(`/api/tasks/${a}/ai?mode=run&provider=duet`, 'POST', {})).status, 409, '処理中は渡し直せない');

    const stop = await tool('kairos_task_action', { id: a, action: 'human' });
    assert.equal(stop.isError, false, stop.text);
    const after = (await tool('kairos_get', { id: a })).data;
    assert.equal(after['ステータス'], '人対応');
    for (const k of ['AI渡し先', 'AI渡し時刻', 'AI追加指示', 'AI処理開始']) assert.equal(after[k], undefined, k + ' が残っている');
    assert.deepEqual(await queue(), []);
  });
});

test('途中で落ちた便は 2 時間後に取り直し、2 回続けば本人へ戻す', async () => {
  await world(async ({ add, api, tool, queue, age }) => {
    const a = hex('a');
    await add(a, '落ちるタスク');
    await api(`/api/tasks/${a}/ai?mode=run&provider=duet`, 'POST', {});
    await age(a, 'AI渡し時刻', 6 * 3600000);
    assert.equal((await tool('kairos_begin', { id: a })).data.duet.何回目, 1);
    await age(a, 'AI処理開始', 119 * 60000);
    assert.equal((await tool('kairos_begin', { id: a })).isError, true, '2 時間までは取り直さない');
    await age(a, 'AI処理開始', 121 * 60000);
    assert.deepEqual(await queue(), ['落ちるタスク']);
    assert.equal((await tool('kairos_begin', { id: a })).data.duet.何回目, 2);
    await age(a, 'AI処理開始', 121 * 60000);
    const third = await tool('kairos_begin', { id: a });
    assert.equal(third.isError, true);
    assert.match(third.text, /人対応 に戻しました/);
    const t = (await tool('kairos_get', { id: a })).data;
    assert.equal(t['ステータス'], '人対応');
    assert.equal(t['AI渡し先'], undefined);
    assert.match(t['説明'], /^Duet 停止 \(\d{4}-\d{2}-\d{2}\): 2 回/);
    assert.deepEqual(await queue(), []);
  });
});

test('取り消し・ほかの AI への渡し直し・完了で印が消え、順番待ちへの空の書き込みでは消えない', async () => {
  await world(async ({ add, api, tool, queue }) => {
    const ids = ['a', 'b', 'c', 'e', 'f'].map(hex), names = ['取り消す', 'Claudeへ', '完了する', '空の書き込み', '解除'];
    for (const [i, id] of ids.entries()) { await add(id, names[i]); assert.equal((await api(`/api/tasks/${id}/ai?mode=run&provider=duet`, 'POST', {})).status, 200); }
    assert.deepEqual(await queue(), names, '先に渡した順');
    await api(`/api/tasks/${ids[0]}/restore`, 'POST', { status: '未着手', aiSince: null, aiTo: null });
    const cl = await api(`/api/tasks/${ids[1]}/ai?mode=run&provider=claude`, 'POST', {});
    assert.equal(cl.status, 200, 'Duet の順番待ちは Claude に渡し直せる');
    assert.ok(cl.data.task.aiSince);
    assert.equal(cl.data.task.aiTo, null);
    await tool('kairos_task_action', { id: ids[2], action: 'done' });
    await tool('kairos_update', { id: ids[3], fields: { AI処理開始: null } });
    await api(`/api/tasks/${ids[4]}/ai-clear`, 'POST');
    assert.deepEqual(await queue(), ['空の書き込み']);
    // 取り終えたあと、互換の書き方 (kairos_update で AI処理開始 を空に) で終えても印は消える
    assert.equal((await tool('kairos_begin', { id: ids[3] })).isError, false);
    await tool('kairos_update', { id: ids[3], fields: { AI処理開始: null } });
    assert.equal((await tool('kairos_get', { id: ids[3] })).data['AI渡し先'], undefined);
    assert.equal((await api(`/api/tasks/${ids[0]}/duet-claim`, 'POST')).status, 409, '渡していないものは取れない');
    assert.equal((await api(`/api/tasks/${ids[2]}/ai?mode=run&provider=duet`, 'POST', {})).status, 409, '完了済みは渡せない');
  });
});

// ---- 画面 ----
const html = src('app.html');
const part = (from, to) => html.slice(html.indexOf(from), html.indexOf(to));
function screen({ fail = false } = {}) {
  const calls = [], nodes = new Map(), listeners = [];
  const node = (k) => { if (!nodes.has(k)) nodes.set(k, { value: '', textContent: '', hidden: true, open: false }); return nodes.get(k); };
  const task = { id: hex('a'), name: '日本語 "題名"', url: 'https://k.test/', status: '人対応', env: [], entry: 'cloud', aiSession: 'https://claude.ai/chat/1' };
  const ctx = {
    history: { state: null }, URL, isAndroid: true, isMac: false, ICONS: { claude: 'claude-icon' }, localStorage: { getItem: () => 'duet', setItem() {} },
    $: node, document: { addEventListener: (...a) => listeners.push(a) }, navigator: { clipboard: { writeText: async () => {} } }, location: { href: 'unchanged', origin: 'https://k.test' },
    copyPrompt: () => calls.push(['copy']), toast: (m) => calls.push(['toast', m]), render: () => {}, openSheet: () => {}, closeSheet: () => { calls.push(['close']); node('#sheetWrap').hidden = true; }, closeReader: () => calls.push(['closeReader']),
    markPending: (id, p) => calls.push(['pending', id, p]), pending: new Map(), pushUndo: (t, l) => calls.push(['undo', t.status, l]), undoLast: () => {}, load: () => {}, setTimeout: () => 0, view: 'today',
    api: async (path, opt) => { calls.push(['api', path, opt]); if (fail) throw new Error('409'); return {}; }, apiFetch: async () => ({}),
    todayStr: '2026-12-22', lastSig: '', sheetTask: task, tasks: [task], task,
  };
  runInNewContext(part('  // ---- AI app routing (', '  // ---- end AI app routing ----') + part('  // 入口の打刻 (2026-10-29)', '  // 過去に Claude で扱ったタスク') + html.match(/  function aiHref\(.*\n/)[0] + part('  function whiffBlock(', '  // ---- end AI handoff UI ----'), ctx);
  return { ctx, calls, node, listeners, task, run: (c) => runInNewContext(c, ctx) };
}

test('画面: Duet を選ぶとアプリを開かず印を付け、タスクに紐づかない依頼は Claude で開く', async () => {
  const s = screen();
  assert.equal(s.run('aiProvider'), 'duet');
  assert.match(s.run('aiHref(task,"run")'), /^#duet-handoff=/);
  assert.match(s.run('claudeHref(task,"update")'), /^#duet-handoff=/);
  assert.match(s.run('claudeLink("まとめて")'), /^intent:\/\/claude\.ai\/new\?q=/);
  assert.equal(s.run('chatName()'), 'Claude');
  assert.match(s.run('aiPickHtml("list")'), /value="duet" checked[^>]*>Duet/);
  await s.run('goClaude(task, aiHref(task,"run"))');
  await new Promise((r) => setImmediate(r));
  assert.equal(s.ctx.location.href, 'unchanged', 'ページを離れない');
  const api = s.calls.find((c) => c[0] === 'api');
  assert.match(api[1], /\/ai\?mode=run&provider=duet&dev=android$/);
  assert.deepEqual([s.task.aiTo, s.task.status, !!s.task.aiActive], ['Duet', '進行中', false]);
  assert.deepEqual(s.calls.find((c) => c[0] === 'undo').slice(0, 2), ['undo', '人対応'], '↩ は渡す前の状態を控える');
  assert.match(s.calls.find((c) => c[0] === 'toast')[1], /Duet に渡しました/);
  assert.equal(s.calls.some((c) => c[0] === 'copy'), false, '前回の Claude のチャットは開かない');
});

test('画面: 追加の指示はシートを閉じる前に控えて渡す。失敗したら元に戻して伝える', async () => {
  const s = screen();
  s.node('#sheetWrap').hidden = false; s.node('#reader').hidden = true;
  s.run('aiExtra={id:task.id,text:"見積もりは2社"}');
  const click = s.listeners.filter(([ev, , cap]) => ev === 'click' && cap).map(([, f]) => f);
  const a = { getAttribute: () => s.run('aiHref(task,"update")') };
  let prevented = 0;
  for (const f of click) f({ target: { closest: (q) => (q.includes('#duet-handoff=') ? a : null) }, preventDefault: () => prevented++, stopImmediatePropagation() {} });
  await new Promise((r) => setImmediate(r));
  assert.equal(prevented, 1);
  const api = s.calls.find((c) => c[0] === 'api');
  assert.match(api[1], /mode=update/);
  assert.equal(JSON.parse(api[2].body).note, '見積もりは2社');

  const f = screen({ fail: true });
  await f.run('handToDuet(task,"run")');
  assert.deepEqual([f.task.aiTo, f.task.status], [null, '人対応']);
  assert.match(f.calls.find((c) => c[0] === 'toast')[1], /渡せませんでした/);
  assert.equal(f.calls.some((c) => c[0] === 'undo'), false);
});
