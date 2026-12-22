import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';

const html = readFileSync(new URL('../src/app.html', import.meta.url), 'utf8');
const part = (from, to) => html.slice(html.indexOf(from), html.indexOf(to));
const helpers = part('  // ---- AI app routing (', '  // ---- end AI app routing ----');
const ui = part('  // ---- AI handoff UI ----', '  // ---- end AI handoff UI ----');
const go = part('  function whiffBlock(', '  // ---- AI handoff UI ----');
const aiHref = html.match(/  function aiHref\(.*\n/)[0];
const task = { id:'a'.repeat(32), name:'日本語 <タスク> & "題名"', url:'https://www.notion.so/test' };
function harness({ saved, key = 'kairos_ai_app_v2', android = false, mac = false, clipboard = async () => {} } = {}) {
  const nodes = new Map(), listeners = [], calls = [], store = new Map(saved ? [[key, saved]] : []);
  const node = (key) => {
    if (!nodes.has(key)) nodes.set(key, { value:'', textContent:'', open:false, hidden:true,
      showModal() { this.open = true; }, close() { this.open = false; },
      focus() { this.focused = true; }, select() { this.selected = true; } });
    return nodes.get(key);
  };
  const context = {
    history:{state:null,pushState(s){this.state=s;},back(){}}, URL, isAndroid:android, isMac:mac, ICONS:{claude:'claude-icon'},
    localStorage:{getItem:k=>store.get(k),setItem:(k,v)=>store.set(k,v)},
    $:node, document:{addEventListener:(...args)=>listeners.push(args)},
    navigator:{clipboard:{writeText:clipboard}}, location:{href:'unchanged'},
    markAi:(...args)=>calls.push(['mark', ...args]), copyPrompt:()=>calls.push(['copy']), toast:(msg, fn, label)=>calls.push(fn ? ['toast', msg, fn, label] : ['toast', msg]),
    render:()=>calls.push(['render']), openSheet:()=>calls.push(['sheet']), closeSheet:()=>calls.push(['close']),
    todayStr:'2026-10-17', lastSig:'old', sheetTask:task, task,
  };
  runInNewContext(helpers + aiHref + go + ui, context);
  const run = code => runInNewContext(code, context);
  return {run, context, node, calls, store, listeners};
}
const decode = href => JSON.parse(decodeURIComponent(href.slice('#ai-handoff='.length)));

test('既定はClaude。未保存・未知・外したアプリの保存値は Claude に戻り、旧キーの選択は引き継がない', () => {
  assert.equal(harness().run('aiProvider'), 'claude');
  assert.equal(harness({saved:'grok'}).run('aiProvider'), 'grok');
  assert.equal(harness({saved:'claude'}).run('aiProvider'), 'claude');
  for (const saved of ['invalid', 'chatgpt', 'antigravity']) assert.equal(harness({saved}).run('aiProvider'), 'claude', saved);
  assert.equal(harness({saved:'grok', key:'kairos_ai_app'}).run('aiProvider'), 'claude', '旧キー');
  const h = harness();
  const sel = h.run('aiSelectHtml()');
  assert.match(sel, /value="claude" selected/);
  assert.match(sel, /value="grok"/);
  assert.doesNotMatch(sel, /ChatGPT|Antigravity|chatgpt|antigravity/);
  const pick = h.run('aiPickHtml("list")');
  assert.match(pick, /role="radiogroup"/);
  assert.match(pick, /value="claude" checked/);
  assert.match(pick, />Grok Bot</);
  assert.match(pick, />Claude</);
});

test('Claudeを選ぶとAndroidのintentとMacの既存起動方法を維持', () => {
  for (const [opts, prefix] of [[{},'https://claude.ai/new?q='],[{android:true},'intent://claude.ai/new?q='],[{mac:true},'claude://claude.ai/new?q=']]) {
    const h = harness(opts);
    h.run('aiProvider="claude"');
    assert.ok(h.run('claudeHref(task,"run")').startsWith(prefix));
    assert.match(h.run('taskPrompt(task,"run")'), /read_conversation/);
  }
});

test('ChatGPT / Antigravityに同じタスク・先行順・更新依頼を渡す', () => {
  const h = harness();
  h.context.chain = [{name:'先行',url:'https://www.notion.so/predecessor'}];
  for (const provider of ['chatgpt','antigravity']) {
    h.run(`aiProvider = "${provider}"`);
    const d = decode(h.run('aiHref(task,"run",chain)'));
    assert.equal(d.provider, provider);
    assert.ok(d.prompt.includes(task.name)); assert.ok(d.prompt.includes(task.url));
    assert.ok(d.prompt.includes('先行（https://www.notion.so/predecessor）'));
    assert.match(d.prompt, /重複実行しない/); assert.doesNotMatch(d.prompt, /read_conversation|立っています/);
    assert.match(decode(h.run('aiHref(task,"update",chain)')).prompt, /内容を見直して更新/);
    assert.match(decode(h.run('aiHref(task,"update",chain)')).prompt, /サブタスク基準に当たれば、確認せずにサブタスクに分けて/);
  }
});

test('役割・見直し・PJの任意の依頼文も選択したアプリへ', () => {
  const h = harness();
  h.run('aiProvider="chatgpt"');
  assert.equal(decode(h.run('claudeLink("役割とプロジェクトを見直す")')).prompt, '役割とプロジェクトを見直す');
});

test('他社のセッションをClaudeへ変換せず、選択したAIと一致する時だけ再開', () => {
  const h = harness({mac:true});
  h.run('aiProvider="claude"');
  h.context.task = {...task, aiSession:'https://claude.ai/chat/example'};
  assert.ok(h.run('aiHref(task)').startsWith('claude://claude.ai/chat/'));
  h.run('aiProvider="chatgpt"');
  assert.equal(decode(h.run('aiHref(task)')).session, null);
  h.context.task.aiSession = 'https://chatgpt.com/c/example';
  assert.equal(decode(h.run('aiHref(task)')).session, h.context.task.aiSession);
  assert.equal(h.run('sessionHref(task.aiSession)'), h.context.task.aiSession);
  assert.equal(decode(h.run('claudeHref(task,"run")')).session, null, '新しいチャットには既存セッションを引き継がない');
  h.run('aiProvider="claude"');
  assert.ok(h.run('aiHref(task)').startsWith('claude://claude.ai/new?'));
  for (const url of ['javascript:alert(1)','https://claude.ai.evil.test/chat/1','http://chatgpt.com/c/1','https://user:password@chatgpt.com/c/1']) {
    h.context.bad = url; assert.equal(h.run('sessionHref(bad)'), '#');
  }
});

test('別AIへのタップとスワイプでは処理中のAPI更新も外部送信もしない', () => {
  const h = harness();
  h.run('aiProvider="chatgpt"');
  h.run('goClaude(task, aiHref(task))');
  assert.equal(h.node('#aiHandoff').open, true);
  assert.equal(h.context.location.href, 'unchanged');
  assert.equal(h.calls.length, 0);
  assert.equal(h.node('#aiOpen').href, 'https://chatgpt.com/');
  assert.doesNotMatch(h.node('#aiOpen').href, /codex|q=/);
});

test('キャプチャで既存の処理中onclickより先に受け渡しを開く', () => {
  const h = harness(), flags = [];
  h.run('aiProvider="antigravity"');
  const [, handler, capture] = h.listeners.find(([name])=>name==='click');
  assert.equal(capture, true);
  handler({target:{closest:()=>({getAttribute:()=>h.run('aiHref(task)')})},
    preventDefault:()=>flags.push('prevent'),stopImmediatePropagation:()=>flags.push('stop')});
  assert.deepEqual(flags,['prevent','stop']); assert.equal(h.calls.length,0);
  assert.equal(h.node('#aiOpen').href,'https://antigravity.google/');
  assert.match(h.node('#aiHandoffHelp').textContent,/Mac/);
});

test('コピー成功と失敗を区別し、失敗時は手動コピーできる', async () => {
  for (const fail of [false,true]) {
    let copied;
    const h = harness({clipboard:async text=>{if(fail) throw Error('denied'); copied=text;}});
    h.run('aiProvider="chatgpt"');
    h.run('openAiHandoff(aiHref(task))');
    await h.node('#aiCopy').onclick();
    if (fail) {
      assert.match(h.node('#aiCopyStatus').textContent,/コピーできませんでした/);
      assert.equal(h.node('#aiHandoffText').selected,true);
    } else {
      assert.equal(copied,h.node('#aiHandoffText').value);
      assert.match(h.node('#aiCopyStatus').textContent,/コピーしました/);
    }
    assert.equal(h.calls.length,0);
  }
});

test('選択だけを保存し依頼文を保存しない。リンクを再描画する', () => {
  const h = harness(); const onChange = h.listeners.find(([type]) => type === 'change')[1];
  onChange({ target:{ id:'aiProvider', value:'chatgpt' } });
  assert.equal(h.run('aiProvider'),'claude', '選択肢に無いアプリは保存しない');
  assert.equal(h.store.size, 0);
  onChange({ target:{ id:'aiProvider', value:'grok' } });
  assert.equal(h.run('aiProvider'),'grok'); assert.equal(h.store.get('kairos_ai_app_v2'),'grok');
  assert.equal(h.store.size,1); assert.equal(h.context.lastSig,''); assert.deepEqual(h.calls,[['render']]);
  onChange({ target:{ dataset:{ aiApp:'' }, value:'claude' } });
  assert.equal(h.run('aiProvider'),'claude'); assert.equal(h.store.get('kairos_ai_app_v2'),'claude');
});

test('保存済みの別AIチャットを開くだけでは処理中にしない', () => {
  const handler = html.match(/    const rs = .*\n/)[0];
  for (const provider of ['claude', 'chatgpt', 'antigravity']) {
    const calls = [], link = {};
    const context = {
      $: () => ({querySelector: () => link}), t: {aiSession: provider},
      sessionProvider: value => value,
      markAi: () => calls.push('mark'), setTimeout: () => {},
    };
    runInNewContext(handler, context);
    link.onclick?.();
    assert.equal(calls.length, provider === 'claude' ? 1 : 0);
  }
});

test('D1モードの依頼文はD1の正本と認証付きAPIを示し、Notionに触れない',()=>{
 const h=harness();
 h.run('aiProvider="chatgpt"');
 h.context.window={KAIROS_STORAGE:'d1'};h.context.location.origin='https://kairos.test';
 h.context.task={...task,url:'https://kairos.test/?page='+task.id};
 const d=decode(h.run('aiHref(task)'));
 assert.match(d.prompt,/【保存先: Kairos D1】/);
 assert.match(d.prompt,/読み書きする先はKairosだけです/);
 assert.match(d.prompt,/https:\/\/kairos.test\/api\/storage\/agent/);
 assert.doesNotMatch(d.prompt.replaceAll(task.url,''),/Notion/);
 h.context.task={...h.context.task,name:'Notion を解約する'};
 assert.match(decode(h.run('aiHref(task)')).prompt,/「Notion を解約する」/);
 assert.equal((d.prompt.match(/【保存先: Kairos D1】/g)||[]).length,1);
});

test('Macは日本語・改行を保持する依頼文付きリンク、既存チャットは継続',()=>{
 const h=harness({mac:true});
 h.run('aiProvider="chatgpt"');
 h.run('openAiHandoff(aiHref(task))');
 assert.equal(decodeURIComponent(h.node('#aiOpen').href.split('?prompt=')[1]),h.node('#aiHandoffText').value);
 assert.ok(h.node('#aiOpen').href.startsWith('codex://new?prompt='));
 assert.equal(h.node('#aiOpen').target,'_self');
 assert.equal(h.node('#aiShare').hidden,true);
 h.context.task={...task,aiSession:'https://chatgpt.com/c/example'};
 h.run('openAiHandoff(aiHref(task))');
 assert.equal(h.node('#aiOpen').href,'https://chatgpt.com/c/example');
 assert.equal(h.node('#aiOpen').target,'_blank');
 assert.equal(h.calls.length,0);
});

test('Androidは共有対応時だけ表示し、取消・失敗を成功としない',async()=>{
 const h=harness({android:true});
 h.run('aiProvider="chatgpt"');
 h.run('openAiHandoff(aiHref(task))');
 assert.equal(h.node('#aiShare').hidden,true);
 let received;
 h.context.navigator.share=async data=>{received=data.text;};
 h.run('openAiHandoff(aiHref(task))');
 assert.equal(h.node('#aiShare').hidden,false);
 await h.node('#aiShare').onclick();
 assert.equal(received,h.node('#aiHandoffText').value);
 assert.equal(h.node('#aiOpen').href,'https://chatgpt.com/');
 for(const name of ['AbortError','NotAllowedError']){
  h.context.navigator.share=async()=>{const e=new Error();e.name=name;throw e;};
  await h.node('#aiShare').onclick();
  assert.match(h.node('#aiCopyStatus').textContent,name==='AbortError'?/キャンセル/:/共有できませんでした/);
 }
 assert.equal(h.calls.length,0);
 h.run('aiProvider="antigravity";openAiHandoff(aiHref(task))');
 assert.equal(h.node('#aiShare').hidden,true);
});

test('更新の続き（前回のセッション）の文面にもサブタスク基準を含める', () => {
  // aiPrompt は harness に読み込んでいないので、関数の本体を source から確かめる
  const body = html.slice(html.indexOf('function aiPrompt('), html.indexOf('function copyPrompt('));
  assert.match(body, /サブタスク基準に当たれば確認せずに分けて/);
});

test('前回のClaudeセッションがあっても、新しいチャットで更新を頼める (2026-11-05)', () => {
  const h = harness();
  h.run('aiProvider="claude"');
  h.context.copyCloudLink = () => h.calls.push(['cloudcopy']);
  h.context.prev = { ...task, aiSession:'https://claude.ai/chat/old' };
  h.run('goClaude(prev, aiHref(prev, "update"), "update")');
  assert.deepEqual(h.calls[0], ['mark', h.context.prev, 'update', true], '既定は前回のセッションの続き');
  assert.equal(h.context.location.href, 'https://claude.ai/chat/old');
  h.calls.length = 0;
  h.run('goClaude(prev, claudeHref(prev, "update"), "update", true)');
  assert.deepEqual(h.calls[0], ['mark', h.context.prev, 'update', false], '新しいチャットは resume にしない (AIセッション は Worker が空にする)');
  assert.ok(!h.calls.some(([k]) => k === 'copy'), '続き用の短い文面はコピーしない');
  assert.ok(h.context.location.href.startsWith('https://claude.ai/new?q='));
  assert.match(decodeURIComponent(h.context.location.href), /内容を見直して更新してください/);
});

test('追加の指示はシートを開いているタスクの依頼文にだけ足す (2026-11-11)', () => {
  const h = harness();
  h.run('aiProvider="claude"');
  const base = h.run('taskPrompt(task,"run")');
  assert.doesNotMatch(base, /追加の指示/, '空なら従来の文面のまま');
  h.run('aiExtra = { id: task.id, text: "  PR は小さく分ける\\n日本語で  " }');
  assert.equal(h.run('taskPrompt(task,"run")'), base, 'シートが閉じていれば足さない (一覧の 🤖・スワイプに漏れない)');
  h.node('#sheetWrap').hidden = false;
  assert.equal(h.run('taskPrompt(task,"run")'), base + '\n【追加の指示】PR は小さく分ける\n日本語で');
  assert.match(decodeURIComponent(h.run('claudeHref(task,"update")')), /内容を見直して更新[\s\S]*【追加の指示】PR は小さく分ける/);
  h.context.other = { ...task, id:'b'.repeat(32) };
  assert.doesNotMatch(h.run('taskPrompt(other,"run")'), /追加の指示/, '別のタスクには足さない');
  h.run('aiProvider = "chatgpt"');
  assert.match(decode(h.run('aiHref(task,"run")')).prompt, /【追加の指示】PR は小さく分ける/);
  h.run('aiExtra = { id: task.id, text: "x".repeat(2000) }');
  assert.equal(h.run('extraOf(task)').length, h.run('AI_EXTRA_MAX'));
  // 続き用の短い文面 (aiPrompt) と、シートの入力欄・閉じたときの消去は source で確かめる
  const body = html.slice(html.indexOf('function aiPrompt('), html.indexOf('function copyPrompt('));
  assert.match(body, /storagePrompt\(withExtra\(t, /);
  assert.match(html, /<textarea id="aiExtra"[^>]*maxlength="\$\{AI_EXTRA_MAX\}"/);
  assert.match(html.slice(html.indexOf('function closeSheet('), html.indexOf('function closeSheet(') + 300), /aiExtra = \{ id: null, text: "" \}/);
  assert.ok(!/localStorage\.setItem\([^)]*aiExtra/.test(html), '追加の指示は端末に保存しない');
});

// 2026-11-14: Claude のチャットは前置きを減らす。kairos_begin を案内し、規約の読み直し (/api/storage/agent) を求めない
test('Claude向けのD1依頼文は kairos_begin を案内し、規約の読み直しを求めない',()=>{
 const h=harness();
 h.run('aiProvider="claude"');
 h.context.window={KAIROS_STORAGE:'d1'};h.context.location.origin='https://kairos.test';
 h.context.task={...task,url:'https://kairos.test/?page='+task.id};
 const q=decodeURIComponent(h.run('claudeHref(task,"run")').split('?q=')[1]);
 assert.match(q,/kairos_begin/);assert.match(q,/read_conversation\("current"\)/);
 assert.match(q,/kairos_rules は読み直さない/);
 assert.match(q,/【保存先: Kairos D1】/);
 assert.doesNotMatch(q,/api\/storage\/agent/);
 assert.equal((q.match(/【保存先: Kairos D1】/g)||[]).length,1);
});

const grokText = (href) => decodeURIComponent(String(href).split('&text=')[1]);

test('Grok Bot の URL は bot-id を使い、禁止文字を除き、1000字と URL 2000字に収める', () => {
  const h = harness({ saved:'grok' });
  assert.equal(h.run('GROK_BOT_ID'), '3ed9fde1-68e6-4739-9ab5-84438566e9c3');
  const cases = [
    ['a\nb\tc', 'a b c'],
    ['a\u200Db\u200Bc\uFEFFd', 'abcd'],
    ['a\u202Eb', 'ab'],
    ['注意\u26A0\uFE0F', '注意\u26A0'],
    ['a\uFFF0b\uFFF8c', 'abc'],
    ['a   b', 'a b'],
    ['x\u{E0100}y', 'xy'],
    ['a\uD800b\uDFFFc', 'abc'],
  ];
  for (const [input, expected] of cases) {
    h.context.sample = input;
    assert.equal(h.run('sanitizeGrokText(sample)'), expected, JSON.stringify(input));
  }
  h.context.sample = ' \n\t ';
  assert.equal(h.run('sanitizeGrokText(sample)'), '');
  const blank = h.run('grokPromptHref(sample)');
  assert.equal(grokText(blank), 'Kairosの依頼');
  assert.ok(blank.startsWith('https://cursor.com/grok-bot/link/v1/prompt?id=3ed9fde1-68e6-4739-9ab5-84438566e9c3&text='));
  assert.ok(blank.length <= 2000);

  assert.equal(h.run('fitGrokText("a".repeat(1001))').length, 1000);
  h.context.long = 'あ'.repeat(1001);
  const longHref = h.run('grokPromptHref(long)');
  const longText = grokText(longHref);
  assert.ok(longText.length <= 1000 && longText.length >= 1);
  assert.ok(longHref.length <= 2000, String(longHref.length));
  assert.ok(longText.length < 1001);

  h.context.task = { ...task, rawDesc: 'なぜ: メモ\n何を: 確認', env: ['クラウド'], entry: 'cloud' };
  const taskHref = h.run('aiHref(task,"run")');
  assert.ok(taskHref.startsWith('https://cursor.com/grok-bot/link/v1/prompt?id=3ed9fde1-68e6-4739-9ab5-84438566e9c3&text='));
  assert.doesNotMatch(taskHref, /claude\.ai/);
  const text = grokText(taskHref);
  assert.match(text, /日本語/);
  assert.match(text, /https:\/\/www\.notion\.so\/test/);
  assert.match(text, /なぜ: メモ 何を: 確認/);
  assert.match(text, new RegExp(task.id));
  assert.doesNotMatch(text, /read_conversation|\n|\t/);
  assert.equal([...text].some((ch) => ch.charCodeAt(0) < 32), false);
});

test('ページを離れるリンク(https)は leavesPage が真。intent・claude://・受け渡し画面は偽 (離れるリンクの直後に history.back しないための判定)', () => {
  const h = harness({ android: true });
  h.run('aiProvider="grok"');
  assert.equal(h.run('leavesPage(aiHref(task,"run"))'), true, 'Grok Bot のプロンプトリンク');
  assert.equal(h.run('leavesPage("https://claude.ai/new?q=x")'), true);
  for (const href of ['intent://claude.ai/new?q=x#Intent;scheme=https;end', 'claude://claude.ai/new?q=x', '#ai-handoff=%7B%7D', '', undefined, null]) {
    assert.equal(h.run('leavesPage(' + JSON.stringify(href ?? null) + ')'), false, String(href));
  }
});

test('🤖 の離れるリンク（シート・読み取り画面・今週の石）は、押した直後に history.back するクローズを使わない', () => {
  const sheetAi = html.match(/querySelectorAll\("a\[data-ai\]"\)\.forEach\(\(a\) => a\.onclick = .*\n/)[0];
  assert.match(sheetAi, /leavesPage\(a\.getAttribute\("href"\)\)/);
  assert.match(sheetAi, /closeSheetForNav\(\)/);
  const reader = html.match(/if \(ai\) ai\.onclick = \(ev\) => \{ const resume = sessionProvider.*\n/)[0];
  assert.match(reader, /closeReaderForNav/);
  const stone = html.match(/\[data-stoneai\]"\); if \(ai\) ai\.onclick = .*\n/)[0];
  assert.match(stone, /leavesPage\(ai\.getAttribute\("href"\)\)/);
  // ForNav 版は history.back を呼ばず、印を replaceState で外す
  for (const name of ['closeSheetForNav', 'closeReaderForNav']) {
    const body = html.slice(html.indexOf('function ' + name), html.indexOf('function ', html.indexOf('function ' + name) + 20));
    assert.doesNotMatch(body, /history\.back\(/, name);
    assert.match(body, /history\.replaceState/, name);
  }
});


test('Grok Bot の依頼文: 日本語の長いメモでも固定の指示は切れず、URL 2000 字に収まる (12/15 の切れの回帰)', () => {
  const h = harness({ saved:'grok' });
  const id = '440a0ed3744645089d144f9271b186c4';
  const page = 'https://tasks-pwa.masaki-saito.workers.dev/?page=' + id;
  const rawDesc = 'なぜ: 12/13 に基本施術料32万円を分割ではなく一括で払った（2026-12-14 先生）。2026年分の矯正費は検査・診断3万円＋基本施術料になり、ふるさと納税の上限は「12月に32万円」前提（約2.5万円下げ）で計算し直す。\n何を: 支払日・支払方法・領収額を確かめ、「2026年分 医療費控除 台帳」と医療費控除タスクに入れ、2026年のふるさと納税の上限を一括前提で再計算する。';
  const name = '③紗綾の矯正 一括払いの額を医療費控除台帳とふるさと納税の枠に反映する';
  h.context.window = { KAIROS_STORAGE: 'd1' };
  h.context.task = { id, name, url: page, rawDesc };
  const href = h.run('aiHref(task,"run")');
  const text = grokText(href);
  assert.ok(href.length <= 2000, String(href.length));
  assert.ok([...text].length <= 1000);
  // 固定の指示は丸ごと入る (12/15 は「処理し、」で切れていた)
  for (const s of [name, page, 'id: ' + id, 'kairos_get で本文と前のタスクのメモを読み、操作規約どおり処理し、終わるときAI処理開始を空にしてください。', '読み書きする先はKairosだけです。']) assert.ok(text.includes(s), s);
  // 固定の指示が先頭で、メモは最後に「…（続きは Kairos）」で切れる
  assert.ok(text.indexOf('kairos_get') < text.indexOf('メモ: '));
  assert.ok(text.endsWith('…（続きは Kairos）'), text.slice(-30));
  assert.ok(text.includes('メモ: なぜ: 12/13'));
  // 12/15 は 363 字目 (「処理し、」) で切れた。今は固定の指示 (D1 の注記まで) が全部入り、メモの途中までが枠いっぱいに入る
  assert.ok(text.length > 363, String(text.length));
  assert.ok(href.length > 1900, String(href.length));
});

test('Grok Bot の依頼文: メモが短ければ全部入り、切れの印は付かない。空メモは「メモ:」自体を出さない', () => {
  const h = harness({ saved:'grok' });
  h.context.task = { ...task, rawDesc: 'なぜ: 短い\n何を: 確認' };
  const t1 = grokText(h.run('aiHref(task,"run")'));
  assert.match(t1, /メモ: なぜ: 短い 何を: 確認$/);
  assert.doesNotMatch(t1, /続きは Kairos/);
  h.context.task = { ...task, rawDesc: '' };
  const t2 = grokText(h.run('aiHref(task,"run")'));
  assert.doesNotMatch(t2, /メモ:/);
  assert.match(t2, /kairos_get で本文と前のタスクのメモを読み/);
});

test('Grok Bot の依頼文: 長いメモ・長い名前・長い追加の指示・先行が重なっても固定の指示は欠けず、サロゲートも割れない', () => {
  const h = harness({ saved:'grok' });
  const fixedTail = 'kairos_get で本文と前のタスクのメモを読み、操作規約どおり処理し、終わるときAI処理開始を空にしてください。';
  h.context.chain = Array.from({ length: 6 }, (_, i) => ({ name: '先行タスクその' + i + 'あいうえおかきくけこ', url: 'https://tasks-pwa.masaki-saito.workers.dev/?page=' + String(i).repeat(32) }));
  for (const [label, rawDesc] of [['日本語', 'あ'.repeat(5000)], ['絵文字', '😀𠮷'.repeat(2000)], ['ASCII', 'x'.repeat(5000)]]) {
    for (const mode of ['run', 'update']) {
      h.context.task = { ...task, id: 'b'.repeat(32), name: '長い名前'.repeat(40), url: 'https://tasks-pwa.masaki-saito.workers.dev/?page=' + 'b'.repeat(32), rawDesc };
      h.context.aiExtra = { id: h.context.task.id, text: '追加'.repeat(400) };
      h.run('aiExtra = { id: task.id, text: "追加".repeat(400) }; $("#sheetWrap").hidden = false');
      const href = h.run('aiHref(task,"' + mode + '",' + (mode === 'run' ? 'chain' : 'undefined') + ')');
      const text = grokText(href);
      const tag = label + '/' + mode;
      assert.ok(href.length <= 2000, tag + ' ' + href.length);
      assert.ok([...text].length <= 1000, tag);
      assert.ok(text.includes(fixedTail), tag + ': 固定の指示が欠けた');
      assert.ok(text.includes('id: ' + 'b'.repeat(32)), tag);
      assert.ok(text.includes('https://tasks-pwa.masaki-saito.workers.dev/?page=' + 'b'.repeat(32)), tag);
      assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(text), tag + ': サロゲートが割れた');
      assert.ok(text.startsWith('「長い名前'), tag);
      assert.ok(text.includes('…」'), tag + ': 長い名前は省略記号で切る');
      assert.match(text, /…（(続きは Kairos|以下省略)）$/, tag);
    }
  }
});

test('Grok Bot の依頼文: 追加の指示はメモより先に入り、先行は run のときだけ付く', () => {
  const h = harness({ saved:'grok' });
  h.context.task = { ...task, rawDesc: 'なぜ: 理由\n何を: 作業' };
  h.run('aiExtra = { id: task.id, text: "急ぎで" }; $("#sheetWrap").hidden = false');
  h.context.chain = [{ name: '先行A', url: 'https://kairos.test/?page=1' }];
  const run = grokText(h.run('aiHref(task,"run",chain)'));
  assert.match(run, /先行から順に進めてください。/);
  assert.ok(run.indexOf('【追加の指示】急ぎで') < run.indexOf('メモ: '));
  assert.ok(run.indexOf('メモ: ') < run.indexOf('先行: 先行A（https://kairos.test/?page=1）'));
  const upd = grokText(h.run('aiHref(task,"update",chain)'));
  assert.match(upd, /内容（期日・実行環境・説明・サブタスク）を見直して更新してください。/);
  assert.doesNotMatch(upd, /先行: /);
});

// 2026-12-23: 止めた理由だけ出して終わると、人対応 のタスクで 🤖 が壊れたように見えた
test('空振り防止で止めたときは「それでも進める」を出し、押せばその場で起動する', () => {
  for (const flags of [{ userTurn:true, whiffMessage:'本人の手番: 人対応のまま変更なし' }, { touchedToday:true, whiffMessage:'今日は別のセッションが着手済み' }]) {
    const h = harness({ android:true });
    h.context.setTimeout = (f) => f();
    h.context.closeSheetForNav = () => {}; h.context.t2 = { ...task, ...flags };
    h.run('goClaude(t2, "intent://claude.ai/new?q=x")');
    assert.equal(h.context.location.href, 'unchanged', '1 回目は起動しない');
    const t = h.calls.find((c) => c[0] === 'toast');
    assert.equal(t[1], flags.whiffMessage); assert.equal(t[3], 'それでも進める');
    assert.equal(h.calls.some((c) => c[0] === 'mark'), false);
    h.node('#reader').hidden = true; t[2]();
    assert.equal(h.context.location.href, 'intent://claude.ai/new?q=x');
    assert.equal(h.calls.some((c) => c[0] === 'mark'), true);
  }
});
test('トーストはシート・暗幕・読み取り画面より上。Duet は選択肢に無く、保存値も Claude に戻る', () => {
  const z = (re) => Number(html.match(re)[1]);
  const toast = z(/\n  \.toast\{[^}]*z-index:(\d+)/);
  assert.ok(toast > z(/\n  \.sheet\{[^}]*z-index:(\d+)/)); assert.ok(toast > z(/\n  \.reader\{[^}]*z-index:(\d+)/));
  assert.equal(harness({ saved:'duet' }).run('aiProvider'), 'claude');
  assert.doesNotMatch(html, /duet/i);
});
