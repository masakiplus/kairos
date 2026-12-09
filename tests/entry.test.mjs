import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import assert from 'node:assert/strict';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import {initD1} from '../src/d1.js';
import {classifyEntry,launchEntry,cloudRepo,parseUsageRows,weekStart,weeklyReport,launchAdd,launchRows,launchStamp,startStats} from '../src/launches.js';
// 2026-10-29: 🤖 の入口 (cloud/mac/cowork) の切り分け規則・打刻・週次集計
const src=name=>readFileSync(new URL('../src/'+name,import.meta.url),'utf8');
const sys={area:'自動化・システム',kind:'作業',env:[]};

test('規則 v2 (2026-11-17): コードの仕事は cloud、それ以外は cowork。Mac は入口にしない',()=>{
 // コードの語があれば Mac が付いていても CC へ
 const k=classifyEntry({area:'自動化・システム',kind:null,env:['Mac','自宅'],name:'Kairos の 🤖 Claude 起動に追加指示のテキストボックスを追加する'});
 assert.deepEqual([k.entry,k.repo],['cloud','masakiplus/kairos']);
 const c=classifyEntry({...sys,name:'saito-tools の棚卸しを直す'});
 assert.deepEqual([c.entry,c.repo],['cloud','masakiplus/saito-tools']);
 assert.equal(classifyEntry({...sys,name:'tasks-pwa の表示'}).repo,'masakiplus/kairos');
 assert.equal(classifyEntry({...sys,name:'画面の不具合'},'src は tools/foo.py').entry,'cloud','本文の語でも当たる');
 assert.equal(classifyEntry({area:'家計・キャッシュフロー',kind:'作業',name:'Kairos に買い物画面を作る'}).entry,'cloud','エリアが違っても作業なら Kairos で当たる');
 assert.equal(classifyEntry({name:'ドリル生成スクリプトの出題を直す'}).entry,'cloud','強い語はどこでも当たる');
 assert.equal(classifyEntry({name:'何でも',env:['クラウド','Mac']}).entry,'cloud','実行環境のクラウドは強い手がかり (Mac は見ない)');
 // コードでないものは実行環境にクラウドがあっても Cowork
 assert.equal(classifyEntry({area:'家計・キャッシュフロー',kind:'判断',env:['クラウド'],name:'¥14,530 を必要支出か裁量かに仕分ける'}).entry,'cowork','判断はクラウドに振らない');
 assert.equal(classifyEntry({area:'子どもの学校',kind:'手続き',env:['スマホ','Mac','クラウド'],name:'水泳の振替日を予約してカレンダーに書く'}).entry,'cowork');
 assert.equal(classifyEntry({...sys,name:'kairos の方針',kind:'判断'}).entry,'cowork');
 // Mac の状態・コネクタが本体なら Cowork (Cowork から Mac につなぐ)
 assert.equal(classifyEntry({...sys,name:'Worker に wrangler secret を入れる',env:['クラウド']}).entry,'cowork');
 assert.equal(classifyEntry({area:'不動産・経理',kind:'作業',env:['Mac'],name:'freee: 10/30 決済の入出金を登録する'}).entry,'cowork');
 assert.equal(classifyEntry({name:'保険の書類をスキャン',env:['Mac']}).entry,'cowork','Mac・紙は入口ではない');
 // 弱い語 (Kairos・API など) は 自動化・システム か 作業・調査 のときだけ。英字は語の境目で当てる
 assert.equal(classifyEntry({area:'家族・健康',kind:'確認',name:'Kairos の習慣を見直す'}).entry,'cowork');
 assert.equal(classifyEntry({...sys,name:'Prophet で着地予測を作る'}).entry,'cowork','PR は Prophet に当てない');
 assert.equal(classifyEntry({name:'学校に連絡'}).entry,'cowork');
 assert.equal(classifyEntry({area:'車・テスラ',kind:'作業',env:['スマホ'],name:'ISSE Super66をらくらくメルカリ便で発送する',rawDesc:'梱包して QR コードで発送する'}).entry,'cowork','QR コードはコードの仕事ではない');
 assert.equal(classifyEntry({area:'家事・DIY',kind:'作業',env:['自宅'],name:'地下の柱の設置場所を決める',rawDesc:'充電コードの取り回しを測る'}).entry,'cowork','充電コードも');
 assert.equal(cloudRepo('saito-workers 移行'),'masakiplus/saito-workers');
});

test('打刻の入口: 規則どおりの飛び先 (cloud/cowork)、Claude 以外はアプリ名、再開は URL の種類',()=>{
 assert.equal(launchEntry({env:['クラウド','Mac']},'claude'),'cloud');
 assert.equal(launchEntry({env:['Mac']},'claude'),'cowork','Mac は Cowork から');
 assert.equal(launchEntry({...sys,name:'kairos の修正'},'claude'),'cloud','実行環境が空でも中身がコードなら claude.ai/code');
 assert.equal(launchEntry({kind:'判断',env:['クラウド'],name:'仕分ける'},'claude'),'cowork');
 assert.equal(launchEntry({env:['クラウド']},'chatgpt'),'chatgpt');
 assert.equal(launchEntry({env:['クラウド']},'claude','https://claude.ai/code/session_x'),'cloud');
 assert.equal(launchEntry({env:['クラウド']},'claude','https://claude.ai/chat/abc'),'cowork','前回のチャットを開き直すならチャット側');
});

test('使用率ログ: 日時と週間% だけを拾い、取得不可・見出しは捨てる',()=>{
 const rows=[['日時(JST)','曜日','週間%'],['---','---','---'],['2026-10-20 06:54','火','取得不可'],['2026-10-20 (動作確認の手動実行)','火','取得不可'],['2026-10-26 17:54','月','0（リセット済み）'],['2026-10-20 08:16（動作確認3回目）','火','8']];
 assert.deepEqual(parseUsageRows(rows),[{at:'2026-10-20T08:16:00+09:00',pct:8},{at:'2026-10-26T17:54:00+09:00',pct:0}]);
});

test('週は月曜 16:00 JST で区切る',()=>{
 const ms=s=>Date.parse(s);
 assert.equal(weekStart(ms('2026-10-26T16:00:00+09:00')),ms('2026-10-26T16:00:00+09:00'));
 assert.equal(weekStart(ms('2026-10-26T15:59:00+09:00')),ms('2026-10-19T16:00:00+09:00'));
 assert.equal(weekStart(ms('2026-11-01T23:00:00+09:00')),ms('2026-10-26T16:00:00+09:00'));
 assert.equal(weekStart(ms('2026-10-27T00:30:00+09:00')),ms('2026-10-26T16:00:00+09:00'),'JST の日付が UTC と違う時間帯');
});

test('週次集計: 入口別の本数・クラウドの割合・枠の 1 日ごとの使用率、クレジット期間の印',()=>{
 const L=[{ts:'2026-11-09T23:00:00Z',entry:'cloud'},{ts:'2026-11-10T01:00:00Z',entry:'cowork'},{ts:'2026-11-10T02:00:00Z',entry:'cloud'},{ts:'2026-11-01T00:00:00Z',entry:'mac'}];
 const U=[{at:'2026-11-10T06:55:00+09:00',pct:3},{at:'2026-11-10T17:54:00+09:00',pct:9},{at:'2026-11-03T06:55:00+09:00',pct:30}];
 const r=weeklyReport(L,U,2,Date.parse('2026-11-11T12:00:00+09:00'));
 assert.equal(r.weeks.length,2);
 const [prev,cur]=r.weeks;
 assert.equal(prev.start,'2026-11-02 16:00 JST');assert.equal(prev.credit,true,'11/5 までのクレジット期間に始まった週');
 assert.equal(cur.start,'2026-11-09 16:00 JST');assert.equal(cur.credit,false);
 assert.deepEqual(cur.launches,{cloud:2,cowork:1});assert.equal(cur.cloudShare,67);
 assert.equal(cur.lastUsagePct,9);
 assert.deepEqual(cur.days[0],{from:'2026-11-09',dow:'月',launches:{cloud:2,cowork:1},usagePct:3,usageAt:'2026-11-10T06:55:00+09:00'});
 assert.equal(cur.days[1].usagePct,9,'火 16:00 以降は火の枠');
 assert.deepEqual(prev.launches,{},'11/1 は前々週');
});

test('打刻: D1 に 1 行ずつ残し、DB が無ければ何もしない',async t=>{
 const sql=new DatabaseSync(':memory:');t.after(()=>sql.close());
 const DB={prepare(q){let a=[];return {bind(...v){a=v;return this;},async run(){return sql.prepare(q).run(...a);},async all(){return {results:sql.prepare(q).all(...a)};}};}};
 await launchAdd({DB},{taskId:'aaaa-bbbb',entry:'cloud',repo:'masakiplus/kairos',mode:'実行',resume:false,device:'android',rule:'cloud',now:Date.parse('2026-10-29T01:00:00Z')});
 const rows=await launchRows({DB},0);
 assert.deepEqual(rows.map(r=>[r.day,r.task_id,r.entry,r.repo,r.resume,r.device]),[['2026-10-29','aaaabbbb','cloud','masakiplus/kairos',0,'android']]);
 assert.deepEqual(await launchAdd({},{taskId:'x',entry:'cloud'}),{ok:true,stored:0});
});

test('開始の打刻: AIセッション が入った時刻を直近の新規起動 1 行にだけ書き、開始所要時間の中央値を出す',async t=>{
 const sql=new DatabaseSync(':memory:');t.after(()=>sql.close());
 const DB={prepare(q){let a=[];return {bind(...v){a=v;return this;},async run(){return sql.prepare(q).run(...a);},async all(){return {results:sql.prepare(q).all(...a)};}};}};
 // 表づくりはモジュールで 1 回だけなので (上のテストの DB で済んでいる)、ここでは同じ形の表を先に置く。列の追加 (ALTER) は下の本体API のテストが通る
 sql.exec('CREATE TABLE launch_log(ts TEXT NOT NULL, day TEXT NOT NULL, task_id TEXT NOT NULL, entry TEXT NOT NULL, repo TEXT, mode TEXT, resume INTEGER NOT NULL DEFAULT 0, device TEXT, rule TEXT, session_at TEXT)');
 const T=Date.parse('2026-11-14T06:00:00Z'),add=(taskId,at,extra={})=>launchAdd({DB},{taskId,entry:'mac',mode:'実行',resume:false,device:'mac',rule:'mac',now:at,...extra});
 await add('aaaa-0001',T-5*3600000);            // 2 時間より前の起動には書かない
 await add('aaaa-0001',T);                      // これに書く
 await add('aaaa-0002',T,{resume:true});        // 前回の続きには書かない
 await add('aaaa-0003',T,{device:'android'});
 assert.equal((await launchStamp({DB},'aaaa-0001',T+38000)).stamped,1);
 assert.equal((await launchStamp({DB},'aaaa-0001',T+90000)).stamped,0,'2 回目は書かない (最初に入った時刻を残す)');
 assert.equal((await launchStamp({DB},'aaaa-0002',T+10000)).stamped,0);
 assert.equal((await launchStamp({DB},'aaaa-0003',T+20000)).stamped,1);
 assert.equal((await launchStamp({DB},'zzzz-9999',T)).stamped,0,'打刻の無いタスクは何もしない');
 assert.deepEqual(await launchStamp({},'x'),{ok:true,stamped:0});
 const rows=await launchRows({DB},0);
 assert.deepEqual(rows.map(r=>[r.task_id,r.session_at]),[['aaaa0001',null],['aaaa0001','2026-11-14T06:00:38.000Z'],['aaaa0002',null],['aaaa0003','2026-11-14T06:00:20.000Z']]);
 assert.deepEqual(startStats(rows),{all:{n:2,median:29,p90:38},mac:{n:1,median:38,p90:38},android:{n:1,median:20,p90:20}});
 assert.deepEqual(startStats([{ts:'2026-11-14T06:00:00Z'}]),{},'打刻が無ければ空');
});

test('本体API: 🤖 で打刻、クラウドで の処理中節はクラウドだけ、実行環境が空のものを規則で埋める',async()=>{
 const ds='d'.repeat(32),ids=['a','b','c','e','f'].map(c=>c.repeat(32));
 const source=src('lab.js')+'\n'+src('d1.js').replace(/^import .*;$/gm,'')+'\n'+src('knowledge.js').replace(/^import .*;$/gm,'').replace(/^export /gm,'')+'\n'+src('icons.js').replaceAll('export const ', 'const ')+'\n'+src('launches.js').replace(/^export /gm,'')+'\n'+['APP_HTML','SW_JS','MANIFEST'].map((name,i)=>'const '+name+'='+JSON.stringify(src(['app.html','sw.txt','manifest.webmanifest'][i]))+';').join('\n')+'\nconst {isMcpPath,mcpRoute}=(()=>{'+src('mcp.js').replace(/^export /gm,'')+'\nreturn {isMcpPath,mcpRoute};})();\n'+src('index.js').replace(/^import .*\n/gm,'');
 const mf=new Miniflare(convertV4MiniflareOptions({modules:true,compatibilityDate:'2026-09-01',d1Databases:['DB'],bindings:{APP_TOKEN:'test-only-token',DATA_BACKEND:'d1',TASKS_DATA_SOURCE_ID:ds,USAGE_LOG_TASK_ID:ids[4]},outboundService:()=>new Response('blocked',{status:500}),script:source}));
 try{
  const db=await mf.getD1Database('DB');await initD1({DB:db});
  await db.prepare('INSERT INTO entity_schemas VALUES(?,?,?)').bind(ds,'tasks',JSON.stringify({properties:{名前:{type:'title'},完了:{type:'checkbox'},ステータス:{type:'status'},エリア:{type:'select',select:{options:[{name:'自動化・システム'}]}},種類:{type:'select',select:{options:[{name:'作業'}]}},実行環境:{type:'multi_select',multi_select:{options:[{name:'Mac'},{name:'紙・郵送'},{name:'クラウド'}]}},担当:{type:'select',select:{options:[]}},AI処理開始:{type:'date'},AI処理種別:{type:'select',select:{options:[{name:'実行'},{name:'更新'}]}},AIセッション:{type:'url'}}})).run();
  const row=(id,name,env,extra={})=>db.prepare('INSERT INTO entities(id,ds,collection,payload) VALUES(?,?,?,?)').bind(id,ds,'tasks',JSON.stringify({id,properties:{名前:{type:'title',title:[{plain_text:name}]},完了:{type:'checkbox',checkbox:false},ステータス:{type:'status',status:{name:'未着手'}},実行環境:{type:'multi_select',multi_select:env.map(name=>({name}))},...extra}})).run();
  const sys={エリア:{type:'select',select:{name:'自動化・システム'}},種類:{type:'select',select:{name:'作業'}}};
  await row(ids[0],'Kairos の画面を直す',['クラウド']);
  await row(ids[1],'Apple Watch の Trade In',['紙・郵送']);
  await row(ids[2],'saito-tools の棚卸しを直す',[],sys);
  await row(ids[3],'launchd の時刻を変える',[],sys);
  await row(ids[4],'学校に連絡',[]);
  const api=async(path,method='GET')=>{const r=await mf.dispatchFetch('https://kairos.test'+path,{method,headers:{Authorization:'Bearer test-only-token','Content-Type':'application/json'}});return {status:r.status,data:await r.json()};};
  assert.equal((await api('/api/tasks/'+ids[0]+'/ai?mode=run&provider=claude&dev=mac','POST')).status,200);
  assert.equal((await api('/api/tasks/'+ids[1]+'/ai?mode=update&provider=claude&dev=android','POST')).status,200);
  const log=(await api('/api/entry/log?days=1')).data.rows;
  assert.deepEqual(log.map(r=>[r.task_id,r.entry,r.repo,r.mode,r.device,r.rule]),[[ids[0],'cloud','masakiplus/kairos','実行','mac','cloud'],[ids[1],'cowork',null,'更新','android','cowork']]);
  const cloudTasks=(await api('/api/tasks?view=cloud')).data.tasks;
  assert.deepEqual(cloudTasks.map(t=>t.name).sort(),['Kairos の画面を直す','saito-tools の棚卸しを直す','launchd の時刻を変える'].sort(),'クラウドで は入口の判定 (コードの仕事) で絞る。紙の 🤖 処理中 は混ぜない');
  assert.ok(cloudTasks.every(t=>t.entry==='cloud'),'一覧の各タスクに entry が載る');
  assert.ok((await api('/api/tasks?view=can')).data.tasks.some(t=>t.name==='Apple Watch の Trade In'),'他のタブには従来どおり出す');
  const dry=(await api('/api/entry/fill?dry=1','POST')).data;
  assert.deepEqual([dry.cloud.map(x=>x.name).sort(),dry.mac,dry.cowork],[['launchd の時刻を変える','saito-tools の棚卸しを直す'],[],1]);
  assert.equal(JSON.parse((await db.prepare('SELECT payload FROM entities WHERE id=?').bind(ids[2]).first()).payload).properties.実行環境.multi_select.length,0,'dry は書かない');
  const fill=(await api('/api/entry/fill','POST')).data;
  assert.match(fill.summary,/クラウドに振った 2 本・Cowork のまま 1 本/);
  const envOf=async id=>JSON.parse((await db.prepare('SELECT payload FROM entities WHERE id=?').bind(id).first()).payload).properties.実行環境.multi_select.map(o=>o.name);
  assert.deepEqual(await envOf(ids[2]),['クラウド']);assert.deepEqual(await envOf(ids[3]),['クラウド']);assert.deepEqual(await envOf(ids[4]),[]);
  assert.deepEqual(await envOf(ids[0]),['クラウド'],'手で付けたものは触らない');
  const again=(await api('/api/entry/fill','POST')).data;
  assert.deepEqual([again.cloud.length,again.mac.length],[0,0],'2 回目は何もしない');
  // 使用率ログの表 (本文の table) を読む。タスクは USAGE_LOG_TASK_ID で差し替え
  const now=new Date(Date.now()+9*3600000),hm=now.toISOString().slice(0,10)+' '+now.toISOString().slice(11,16);
  const cell=s=>[{type:'text',text:{content:s},plain_text:s}];
  const tr=cs=>({object:'block',type:'table_row',table_row:{cells:cs.map(cell)}});
  await db.prepare('INSERT INTO entity_bodies VALUES(?,1)').bind(ids[4]).run();
  const put=await mf.dispatchFetch('https://kairos.test/api/data/blocks/'+ids[4]+'/children',{method:'PATCH',headers:{Authorization:'Bearer test-only-token','Content-Type':'application/json'},body:JSON.stringify({children:[{object:'block',type:'paragraph',paragraph:{rich_text:cell('所見')}},{object:'block',type:'table',table:{table_width:3,has_column_header:true,children:[tr(['日時(JST)','曜日','週間%']),tr(['2026-10-20 06:54','火','取得不可']),tr([hm,'木','12'])]}}]})});
  assert.equal(put.status,200,await put.clone().text());
  const wk=(await api('/api/entry/weekly?weeks=2')).data;
  assert.equal(wk.weeks.length,2);assert.equal(wk.weeks[1].launches.cloud,1);
  assert.equal(wk.weeks[1].lastUsagePct,12,'本文の表から週間% を拾う');assert.equal(wk.usageSamples,1);
  assert.equal((await api('/api/entry/rules')).data.version,4);
  // 2026-11-14: AIセッション を書くと launch_log に開始の打刻が入る (kairos_begin・kairos_update・直接 PATCH が同じ道)
  const patch=await mf.dispatchFetch('https://kairos.test/api/data/pages/'+ids[0],{method:'PATCH',headers:{Authorization:'Bearer test-only-token','Content-Type':'application/json'},body:JSON.stringify({properties:{AIセッション:{url:'https://claude.ai/chat/abc'}}})});
  assert.equal(patch.status,200,await patch.clone().text());
  const other=await mf.dispatchFetch('https://kairos.test/api/data/pages/'+ids[1],{method:'PATCH',headers:{Authorization:'Bearer test-only-token','Content-Type':'application/json'},body:JSON.stringify({properties:{ステータス:{status:{name:'進行中'}}}})});
  assert.equal(other.status,200,await other.clone().text());
  const log2=(await api('/api/entry/log?days=1')).data.rows;
  assert.ok(log2.find(r=>r.task_id===ids[0]).session_at,'AIセッション を書いた行に打刻');
  assert.equal(log2.find(r=>r.task_id===ids[1]).session_at,null,'ほかの列の更新では打刻しない');
  const wk2=(await api('/api/entry/weekly?weeks=1')).data.weeks[0].startSec;
  assert.equal(wk2.all.n,1);assert.equal(wk2.mac.n,1,'端末別 (dev=mac) の集計');
 }finally{await mf.dispose();}
});

test('規則 v4 (2026-12-09): 実行環境の Cowork は ☁️ を外した印で、コードの語があっても cowork',()=>{
 const name='Kairos の 🤖 Claude 起動に追加指示のテキストボックスを追加する';
 assert.equal(classifyEntry({...sys,name}).entry,'cloud','印が無ければ語で cloud');
 const c=classifyEntry({...sys,env:['Cowork','Mac'],name});
 assert.deepEqual([c.entry,c.why],['cowork','実行環境: Cowork']);
 assert.equal(classifyEntry({...sys,env:['Cowork'],name:'x'},'saito-tools の .py を直す').entry,'cowork','本文の語でも戻らない');
 assert.equal(launchEntry({...sys,env:['Cowork'],name},'claude',null),'cowork','打刻も同じ判定');
});
