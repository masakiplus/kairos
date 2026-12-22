// D1 is the source of truth in DATA_BACKEND=d1. Notion is used only by explicit
// migration endpoints while the backend is still notion; there is no read fallback.
import { nget, completeRelations } from './lab.js';
import { knowledgeCaptureAllowed, knowledgeAfterCapturePage, knowledgeRefreshRoute } from './knowledge.js';
import { nestedRoute, extraAssetAllowed } from './nested.js';
import { recordHumanSnap } from './whiff.js';
export const collectionVars = {tasks:'TASKS_DATA_SOURCE_ID',projects:'PROJECTS_DATA_SOURCE_ID',roles:'ROLES_DATA_SOURCE_ID',decisions:'DECISIONS_DATA_SOURCE_ID',habits:'HABITS_DATA_SOURCE_ID',habit_log:'HABIT_LOG_DATA_SOURCE_ID'};
export const cleanId = x => String(x || '').replace(/-/g,'').toLowerCase();
// 6つの中核コレクション以外(Sessions・Daily など)を登録できる。名前は小文字英数字と _ だけ(予約語は不可)。
export const reservedCollections = new Set(['pages','nested',...Object.keys(collectionVars)]);
export const isExtraName = n => /^[a-z][a-z0-9_]{1,31}$/.test(n || '') && !reservedCollections.has(n);
// データソース ID から collection 名を引く。中核は環境変数、それ以外は entity_schemas に登録された名前。
export async function isExtraEntity(env,id) {
 const row=await env.DB.prepare('SELECT collection FROM entities WHERE id=?').bind(id).first();
 return !!row && !(row.collection in collectionVars) && !['pages','nested'].includes(row.collection);
}
export async function collectionOfSource(env,source) {
 const s=cleanId(source);
 const core=Object.entries(collectionVars).find(([,key])=>cleanId(env[key])===s)?.[0];
 if(core)return core;
 const row=await env.DB.prepare('SELECT collection FROM entity_schemas WHERE id=?').bind(s).first();
 return row?.collection || null;
}
// 本文を Kairos 側で最後に書いた時刻 (2026-10-29)。id は本文の持ち主(入れ子のブロックなら最寄りのページ)。
// entity_body_versions は「取り込んだときの元ページの更新時刻」なので、両方を見れば取り込み後に Kairos で書かれたかが分かる。
// 知識文書の早送り(Notion で取り込み後に動いた本文を取り直す)は、ここに行がある文書を上書きしない。
const BODY_EDITS_TABLE=`CREATE TABLE IF NOT EXISTS entity_body_edits(id TEXT PRIMARY KEY, edited TEXT NOT NULL)`;
/** 入れ子のブロックからでも、本文の持ち主のページへ「Kairos で書いた」印を付ける文。書き込みと同じ batch に入れる。 */
export function bodyEditStatement(env,id,now){
 return env.DB.prepare(`INSERT INTO entity_body_edits(id,edited) WITH RECURSIVE up(id,d) AS (SELECT ?1,0 UNION ALL SELECT c.parent_id,up.d+1 FROM entity_children c JOIN up ON c.id=up.id WHERE up.d<32) SELECT up.id,?2 FROM up WHERE up.id IN (SELECT id FROM entities) ORDER BY up.d LIMIT 1 ON CONFLICT(id) DO UPDATE SET edited=excluded.edited`).bind(cleanId(id),now);
}
const schema = [
 `CREATE TABLE IF NOT EXISTS entities(id TEXT PRIMARY KEY, ds TEXT, collection TEXT NOT NULL, payload TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1)`,
 `CREATE INDEX IF NOT EXISTS entities_ds ON entities(ds)`,
 `CREATE INDEX IF NOT EXISTS entities_revision ON entities(revision)`,
 `CREATE TABLE IF NOT EXISTS entity_schemas(id TEXT PRIMARY KEY, collection TEXT NOT NULL, payload TEXT NOT NULL)`,
 `CREATE TABLE IF NOT EXISTS entity_links(from_id TEXT NOT NULL, prop TEXT NOT NULL, to_id TEXT NOT NULL, PRIMARY KEY(from_id,prop,to_id))`,
 `CREATE INDEX IF NOT EXISTS entity_links_to ON entity_links(to_id)`,
 `CREATE TABLE IF NOT EXISTS entity_children(parent_id TEXT NOT NULL, id TEXT NOT NULL, position INTEGER NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(parent_id,id))`,
 // 2026-10-31: id だけで引く箇所（親たどりの再帰・ブロック削除・SELECT ... WHERE id=?）が毎回 39 万行を全件走査し、D1 が CPU 上限でリセットされていた
 `CREATE INDEX IF NOT EXISTS entity_children_id ON entity_children(id)`,
 `CREATE TABLE IF NOT EXISTS entity_bodies(id TEXT PRIMARY KEY, complete INTEGER NOT NULL DEFAULT 0)`,
 `CREATE TABLE IF NOT EXISTS entity_body_versions(id TEXT PRIMARY KEY, updated TEXT)`,
 `CREATE TABLE IF NOT EXISTS entity_databases(id TEXT PRIMARY KEY, payload TEXT NOT NULL)`,
 `CREATE TABLE IF NOT EXISTS entity_assets(id TEXT PRIMARY KEY, mime TEXT, size INTEGER, name TEXT, complete INTEGER NOT NULL DEFAULT 0)`,
 `CREATE TABLE IF NOT EXISTS entity_asset_chunks(id TEXT NOT NULL, part INTEGER NOT NULL, bytes BLOB NOT NULL, PRIMARY KEY(id,part))`,
 `CREATE TABLE IF NOT EXISTS storage_control(key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
 BODY_EDITS_TABLE,
 `CREATE TABLE IF NOT EXISTS task_human_snap(id TEXT PRIMARY KEY, at TEXT NOT NULL, due TEXT, children TEXT NOT NULL, body TEXT)`,
 `INSERT OR IGNORE INTO storage_control VALUES('rev','0')`,
];
export async function initD1(env) {for(const sql of schema) await env.DB.prepare(sql).run();}
// 選択肢の追加 (2026-10-29)。スキーマの options に同じ名前が無いときだけ末尾へ足す冪等な移行で、既存の選択肢・並び順・タスクの値には触れない。
// D1 の正本はここなので、デプロイ後の最初の要求で isolate ごとに 1 回流す (2 回目以降は 0 行更新)。
export const optionMigrations = [
 {collection:'tasks',property:'実行環境',option:{id:'kairos-cloud',name:'クラウド',color:'blue',description:null}},
 // ☁️ を外した印 (2026-12-09): コードの語があってもクラウドに飛ばさず、夜間の entryFill もクラウドを付け直さない (launches.js の cowork.env)
 {collection:'tasks',property:'実行環境',option:{id:'kairos-cowork',name:'Cowork',color:'gray',description:null}},
 // 買ったつもり (2026-12-18 退役): 新しい選択肢は足さない。既に入っている選択肢とタスクの値は消さない (買い物では見ない)。
 // 🖥 Mac待ち (2026-11-17): AI の手番のまま Mac・ブラウザのつながるセッションを待つステータス。人対応 とは別 (index.js MAC_WAIT)
 {collection:'tasks',property:'ステータス',type:'status',option:{id:'kairos-macwait',name:'Mac待ち',color:'purple',description:null}},
 // コストコ多摩境倉庫店 (2026-11-23): 購入履歴の 店舗 は単一選択 (select)
 {collection:'costco_history',property:'店舗',type:'select',option:{id:'kairos-costco-tamasakai',name:'多摩境倉庫店',color:'green',description:null}}, // 習慣の頻度に 月1 (2026-11-29): 家族で博物館・美術館に行くような月1回ペースの習慣用
 {collection:'habits',property:'頻度',type:'select',option:{id:'kairos-freq-monthly',name:'月1',color:'purple',description:null}},
];
export async function ensureSchemaOptions(env) {
 const stmts=optionMigrations.map(({collection,property,type='multi_select',option})=>{
  const path='$.properties.'+JSON.stringify(property)+'.'+type+'.options';
  return env.DB.prepare(`UPDATE entity_schemas SET payload=json_insert(payload,?1,json(?2)) WHERE collection=?3 AND json_type(payload,?4)='array' AND NOT EXISTS (SELECT 1 FROM json_each(entity_schemas.payload,?4) WHERE json_extract(value,'$.name')=?5)`).bind(path+'[#]',JSON.stringify(option),collection,path,option.name);
 });
 if(stmts.length)await env.DB.batch(stmts);
}
// 列の追加 (2026-12-09)。スキーマに同じ名前の列が無いときだけ足す冪等な移行で、既存の列・行の値には触れない。
// ensureSchemaOptions と同じく isolate ごとに 1 回流す (2 回目以降は 0 行更新)。
export const propertyMigrations = [
 // 📝 drill_queue (2026-12-09): 採点した紙の原本 (Drive) のリンク。チャットや Telegram に貼った写真は原本が残らず、後から見直せなかったため。Mac の pull_srs_queue.py が sheet_log の url に渡す
 {collection:'drill_queue',name:'原本',def:{id:'kairos-genpon',name:'原本',type:'url',url:{}}},
 // 📮 Duet に渡す (2026-12-22): Claude Duet は外から起こせないので、押したら印だけ付け、Duet の1時間ごとの便が拾う (docs/ai-handoff.md)
 {collection:'tasks',name:'AI渡し先',def:{id:'kairos-ai-to',name:'AI渡し先',type:'select',select:{options:[{id:'ai-to-duet',name:'Duet',color:'orange',description:null}]}}},
 {collection:'tasks',name:'AI渡し時刻',def:{id:'kairos-ai-to-at',name:'AI渡し時刻',type:'date',date:{}}},
 {collection:'tasks',name:'AI追加指示',def:{id:'kairos-ai-note',name:'AI追加指示',type:'rich_text',rich_text:{}}},
];
export async function ensureSchemaProperties(env) {
 const stmts=propertyMigrations.map(({collection,name,def})=>{
  const path='$.properties.'+JSON.stringify(name);
  return env.DB.prepare(`UPDATE entity_schemas SET payload=json_set(payload,?1,json(?2)) WHERE collection=?3 AND json_type(payload,'$.properties')='object' AND json_type(payload,?1) IS NULL`).bind(path,JSON.stringify(def),collection);
 });
 if(stmts.length)await env.DB.batch(stmts);
}
// 🛒 買い物画面 (2026-11-02): tasks に 必要度 (選択)・セール窓 (セール窓マスターへのリレーション) を足し、
// 追加コレクション sale_windows (セール窓マスター) を作って初期の窓を入れる。どれも「無いときだけ」足す冪等な移行で、
// 既にあれば SELECT 1 本で抜ける (書き込みは rev を進めるので毎回は流さない)。窓の日付は確度=予想のものを人か AI が後で直す。
// 定数は src/shopping.js から再公開する (d1.js は他のモジュールに読み込み時の依存を持たない。テストは import を外して連結するため)
// (文字列を直に export しない: テストは全ソースを 1 本の Worker に連結し、Workers は文字列の export を受け付けないため 1 つの object にまとめる)
export const SHOP_CONST={SALE_WINDOWS_DS:'5a1ec0de00004b1d8000000000000001',NEED_OPTIONS:['A 必需・期限あり','B 急がない必要品','C 欲しいだけ']}; // セール窓マスターの ID は Notion 由来ではなく Kairos で作ったので固定値
const {SALE_WINDOWS_DS,NEED_OPTIONS}=SHOP_CONST;
const hy=id=>id.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/,'$1-$2-$3-$4-$5');
export const shoppingProperties = {
 '必要度':{id:'kairos-need',name:'必要度',type:'select',select:{options:[{id:'need-a',name:NEED_OPTIONS[0],color:'red',description:null},{id:'need-b',name:NEED_OPTIONS[1],color:'yellow',description:null},{id:'need-c',name:NEED_OPTIONS[2],color:'gray',description:null}]}},
 'セール窓':{id:'kairos-sale',name:'セール窓',type:'relation',relation:{data_source_id:hy(SALE_WINDOWS_DS),type:'single_property',single_property:{}}},
};
export const saleWindowSchema = {object:'data_source',id:hy(SALE_WINDOWS_DS),title:[{type:'text',text:{content:'セール窓'},plain_text:'セール窓'}],properties:{
 '名前':{id:'title',name:'名前',type:'title',title:{}},
 '店':{id:'shop',name:'店',type:'select',select:{options:['楽天','Amazon','無印','IKEA','コストコ','その他'].map((n,i)=>({id:'shop-'+i,name:n,color:['red','orange','brown','blue','purple','gray'][i],description:null}))}},
 '開始日':{id:'start',name:'開始日',type:'date',date:{}},
 '終了日':{id:'end',name:'終了日',type:'date',date:{}},
 '確度':{id:'cert',name:'確度',type:'select',select:{options:[{id:'cert-fixed',name:'確定',color:'green',description:null},{id:'cert-guess',name:'予想',color:'gray',description:null}]}},
 'メモ':{id:'memo',name:'メモ',type:'rich_text',rich_text:{}},
}};
// 初期の窓 (2026-11-02 時点)。お買い物マラソン 11月は楽天の公式ページで確定、ほかは予想
export const saleWindowSeeds = [
 {id:'5a1ec0de00004b1d8000000000001101',name:'楽天お買い物マラソン 11月',shop:'楽天',start:'2026-11-04',end:'2026-11-11',cert:'確定',memo:'11/4 20:00〜11/11 01:59（楽天市場の公式ページ）'},
 {id:'5a1ec0de00004b1d8000000000001102',name:'Amazon ブラックフライデー 2026',shop:'Amazon',start:'2026-11-20',end:'2026-11-30',cert:'予想',memo:'未発表。先行 11/20〜22・本セール 11/23〜30 の予想。2025 は 11/14 に発表'},
 {id:'5a1ec0de00004b1d8000000000001103',name:'楽天スーパーSALE 12月',shop:'楽天',start:'2026-12-04',end:'2026-12-11',cert:'予想',memo:'例年 12月第1週の 20:00〜翌週 01:59'},
];
const txt=s=>[{type:'text',text:{content:s},plain_text:s,annotations:{}}];
export function saleWindowPage(w,now){
 return {object:'page',id:hy(w.id),created_time:now,last_edited_time:now,archived:false,in_trash:false,icon:{type:'emoji',emoji:'🏷️'},parent:{type:'data_source_id',data_source_id:hy(SALE_WINDOWS_DS)},url:'/api/page/'+w.id,properties:{
  '名前':{id:'title',type:'title',title:txt(w.name)},'店':{id:'shop',type:'select',select:{name:w.shop}},
  '開始日':{id:'start',type:'date',date:{start:w.start,end:null,time_zone:null}},'終了日':{id:'end',type:'date',date:{start:w.end,end:null,time_zone:null}},
  '確度':{id:'cert',type:'select',select:{name:w.cert}},'メモ':{id:'memo',type:'rich_text',rich_text:txt(w.memo)}}};
}
export async function ensureShopping(env){
 const [src,tasks]=await env.DB.batch([
  env.DB.prepare('SELECT 1 n FROM entity_schemas WHERE id=?').bind(SALE_WINDOWS_DS),
  env.DB.prepare("SELECT id,json_type(payload,'$.properties.\"必要度\"') need,json_type(payload,'$.properties.\"セール窓\"') sale FROM entity_schemas WHERE collection='tasks'"),
 ]);
 const stmts=[],now=new Date().toISOString();
 if(!src.results?.length){
  stmts.push(env.DB.prepare('INSERT OR IGNORE INTO entity_schemas VALUES(?,?,?)').bind(SALE_WINDOWS_DS,'sale_windows',JSON.stringify(saleWindowSchema)));
  for(const w of saleWindowSeeds)stmts.push(
   env.DB.prepare('INSERT OR IGNORE INTO entities(id,ds,collection,payload) VALUES(?,?,?,?)').bind(w.id,SALE_WINDOWS_DS,'sale_windows',JSON.stringify(saleWindowPage(w,now))),
   env.DB.prepare('INSERT OR IGNORE INTO entity_bodies VALUES(?,1)').bind(w.id),
   env.DB.prepare('INSERT OR IGNORE INTO entity_body_versions VALUES(?,?)').bind(w.id,now));
 }
 for(const r of tasks.results || [])for(const [name,def] of Object.entries(shoppingProperties)){
  if(r[name==='必要度'?'need':'sale'])continue;
  stmts.push(env.DB.prepare('UPDATE entity_schemas SET payload=json_set(payload,?,json(?)) WHERE id=? AND json_type(payload,?) IS NULL').bind('$.properties.'+JSON.stringify(name),JSON.stringify(def),r.id,'$.properties.'+JSON.stringify(name)));
 }
 if(stmts.length)await env.DB.batch(stmts);
 return stmts.length;
}
// 🖥 Mac ジョブ (2026-11-28): Duet などクラウドのセッションが Mac で登録済みスクリプトを動かしてもらう受け口。
// 追加コレクション mac_jobs。行を書くのは MCP の kairos_create、拾って実行し結果を書き戻すのは Mac の saito-tools/mac_jobs/runner.py。
// 何を動かせるかは Mac 側の登録表 (registry.json) だけが決める。ここは依頼と結果を置く表で、実行の可否は持たない。
// sale_windows と同じく「無いときだけ」作る冪等な移行。ID は Kairos で作ったので固定値
export const MAC_JOBS_CONST={DS:'3ac70b50000040b18000000000000001'}; // 文字列を直に export しない (上の SHOP_CONST と同じ理由)
const MAC_JOBS_DS=MAC_JOBS_CONST.DS;
const MAC_JOB_STATES=[['待ち','yellow'],['承認待ち','orange'],['実行中','blue'],['完了','green'],['失敗','red'],['拒否','gray'],['期限切れ','gray']];
export const macJobsSchema = {object:'data_source',id:hy(MAC_JOBS_DS),title:[{type:'text',text:{content:'Mac ジョブ'},plain_text:'Mac ジョブ'}],properties:{
 '名前':{id:'title',name:'名前',type:'title',title:{}},
 '引数':{id:'args',name:'引数',type:'rich_text',rich_text:{}},
 '状態':{id:'state',name:'状態',type:'select',select:{options:MAC_JOB_STATES.map(([n,c],i)=>({id:'mj-'+i,name:n,color:c,description:null}))}},
 '依頼元':{id:'from',name:'依頼元',type:'rich_text',rich_text:{}},
 '終了コード':{id:'rc',name:'終了コード',type:'number',number:{format:'number'}},
 '開始':{id:'started',name:'開始',type:'date',date:{}},
 '終了':{id:'ended',name:'終了',type:'date',date:{}},
 '結果':{id:'result',name:'結果',type:'rich_text',rich_text:{}},
 '成果物':{id:'out',name:'成果物',type:'url',url:{}},
 '作成':{id:'created',name:'作成',type:'created_time',created_time:{}},
}};
export async function ensureMacJobs(env){
 const r=await env.DB.prepare('SELECT 1 n FROM entity_schemas WHERE id=?').bind(MAC_JOBS_DS).first();
 if(r)return 0;
 await env.DB.prepare('INSERT OR IGNORE INTO entity_schemas VALUES(?,?,?)').bind(MAC_JOBS_DS,'mac_jobs',JSON.stringify(macJobsSchema)).run();
 return 1;
}
const optionsDone=new WeakSet();
// 切り替え後は /api/storage/init を呼べないので、無いときだけ作る (作る文は rev を進めるので、毎回は流さない)
export async function ensureBodyEdits(env){
 const t=await env.DB.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='entity_body_edits'").first();
 if(!t)await env.DB.prepare(BODY_EDITS_TABLE).run();
}
export async function ensureHumanSnapTable(env){
 const t=await env.DB.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='task_human_snap'").first();
 if(!t)await env.DB.prepare("CREATE TABLE IF NOT EXISTS task_human_snap(id TEXT PRIMARY KEY, at TEXT NOT NULL, due TEXT, children TEXT NOT NULL, body TEXT)").run();
}
const rt = a => (a || []).map(x=>x.plain_text ?? x.text?.content ?? '').join('');
const sourceIds = new WeakMap();
export async function d1Environment(env) {
 let cached=sourceIds.get(env.DB);
 if(!cached || Date.now()-cached.at>5000) {cached={at:Date.now(),promise:env.DB.batch([env.DB.prepare('SELECT id,collection FROM entity_schemas'),env.DB.prepare("SELECT value FROM storage_control WHERE key='presence_page_id'")])};sourceIds.set(env.DB,cached);}
 if(!env.D1_READ_ONLY&&!optionsDone.has(env.DB)){optionsDone.add(env.DB);try{await ensureSchemaOptions(env);await ensureSchemaProperties(env);await ensureBodyEdits(env);await ensureHumanSnapTable(env);await ensureShopping(env);await ensureMacJobs(env);}catch(e){optionsDone.delete(env.DB);console.error('ensureSchemaOptions failed',String(e?.message ?? e));}}
 const [sources,presence]=await cached.promise,copy={...env};
 for(const row of sources.results || [])if(collectionVars[row.collection])copy[collectionVars[row.collection]]=row.id;
 if(presence.results?.[0])copy.PRESENCE_PAGE_ID=presence.results[0].value;
 return copy;
}
const jsonPath = key => '$.properties.'+JSON.stringify(key);
function normalizeProperty(value, definition={}) {
 const type=value.type || definition.type || Object.keys(value).find(k=>k!=='id');
 const p={...value,type,id:definition.id || value.id};
 if(type==='title'||type==='rich_text') p[type]=(value[type] || []).map(x=>({...x,type:x.type || 'text',plain_text:x.plain_text ?? x.text?.content ?? '',annotations:x.annotations || {}}));
 if(type==='relation') {p.relation=(value.relation || []).map(x=>({id:x.id}));p.has_more=false;}
 return p;
}
// タスクの完了は 完了✓・完了日・ステータス=完了 の 3 点がそろう (docs/rules.md §2)。MCP の作成・PWA・互換 API の直接 PATCH のどこから来ても、ここで片肺完了を作らせない (2026-11-14)
const tripleDayJst = () => new Date(Date.now()+9*3600e3).toISOString().slice(0,10);
function taskDoneTriple(input, current, definition={}) {
 const touchDone='完了' in input,touchSt='ステータス' in input;
 if(!touchDone&&!touchSt)return input;
 const has=k=>!!(definition[k] || current?.[k] || input[k]),out={...input};
 const curDone=current?.['完了']?.checkbox===true;
 const st=touchSt?(input['ステータス']?.status?.name ?? null):(current?.['ステータス']?.status?.name ?? null);
 let done;
 if(touchDone)done=input['完了']?.checkbox===true;
 else if(st==='完了')done=true;
 else if(curDone)throw new Error('完了済みのタスクのステータスは変えられません。未完了に戻すなら reopen（完了・完了日・ステータスを一緒に戻します）');
 else return input;
 if(done) {
  if(touchSt&&st!=='完了')throw new Error('完了 を立てるなら ステータス は 完了 だけです（完了・完了日・ステータスは 3 点セット）');
  if(has('完了'))out['完了']={checkbox:true};
  if(has('ステータス'))out['ステータス']={status:{name:'完了'}};
  const keep=input['完了日']?.date?.start || (!('完了日' in input)&&curDone&&current?.['完了日']?.date?.start);
  if(has('完了日')&&!keep)out['完了日']={date:{start:tripleDayJst()}};
 } else {
  if(touchSt&&st==='完了')throw new Error('ステータス を 完了 にするなら 完了 も立てます（完了・完了日・ステータスは 3 点セット）');
  if(has('完了日'))out['完了日']={date:null};
  if(st==='完了'&&has('ステータス'))out['ステータス']={status:{name:'未着手'}};
 }
 return out;
}
function normalizeBlock(input) {
 const b=structuredClone(input),type=b.type || Object.keys(b).find(k=>['paragraph','heading_1','heading_2','heading_3','bulleted_list_item','numbered_list_item','to_do','quote','callout','toggle','code','divider','table','table_row','image','file','pdf'].includes(k));
 if(!type)throw new Error('Block type required');
 b.type=type;b.id ||= crypto.randomUUID();const v=b[type] || (b[type]={});
 // Kairos で足したブロックにも時刻を持たせる。無いと本文の更新時刻(ミラー・控え・ナッジの判定)が取り込み時のまま止まる (2026-10-29)
 const now=new Date().toISOString();b.object ||= 'block';b.created_time ||= now;b.last_edited_time ||= now;
 for(const key of ['rich_text','caption'])if(v[key])v[key]=v[key].map(x=>({...x,type:x.type || 'text',plain_text:x.plain_text ?? x.text?.content ?? '',annotations:x.annotations || {}}));
 if(v.cells)v.cells=v.cells.map(cell=>cell.map(x=>({...x,type:x.type || 'text',plain_text:x.plain_text ?? x.text?.content ?? ''})));
 b.has_children=!!v.children?.length || !!b.has_children;return b;
}
function blockStatements(env,parent,inputs,start=0) {
 const blocks=inputs.map(normalizeBlock),stmts=[];
 // start==null は末尾追記。position は各 INSERT の中で MAX+1 にする (2026-12-17)。
 // 件数だと削除でできた欠番の途中に入り、batch の前に MAX を読むと同時追記が同じ position になる。
 // 入れ子は新しい親の先頭からなので 0 のまま。
 const append=(pid,list,offset)=>list.forEach((b,i)=>{
  const id=cleanId(b.id),payload=JSON.stringify(b);
  if(offset==null)stmts.push(env.DB.prepare('INSERT INTO entity_children(parent_id,id,position,payload) VALUES(?,?, (SELECT COALESCE(MAX(position)+1,0) FROM entity_children WHERE parent_id=?), ?)').bind(pid,id,pid,payload));
  else stmts.push(env.DB.prepare('INSERT INTO entity_children VALUES(?,?,?,?)').bind(pid,id,offset+i,payload));
  const children=b[b.type]?.children || [];if(children.length){stmts.push(env.DB.prepare('INSERT OR REPLACE INTO entity_bodies VALUES(?,1)').bind(id));append(id,children.map(normalizeBlock),0);}
 });
 append(parent,blocks,start);return {blocks,stmts};
}
async function storePage(env,page,coll,ds,existing,extra) {
 if(existing?.payload === JSON.stringify(page) && existing.collection === coll && existing.ds === cleanId(ds)) return;
 const stmts=[env.DB.prepare(`INSERT INTO entities(id,ds,collection,payload) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET ds=excluded.ds,collection=excluded.collection,payload=excluded.payload,revision=entities.revision+1`).bind(cleanId(page.id),cleanId(ds),coll,JSON.stringify(page))];
 for(const [name,p] of Object.entries(page.properties || {})) if(p.type==='relation') {
  stmts.push(env.DB.prepare('DELETE FROM entity_links WHERE from_id=? AND prop=?').bind(cleanId(page.id),name));
  for(const rel of p.relation || []) stmts.push(env.DB.prepare('INSERT OR IGNORE INTO entity_links VALUES(?,?,?)').bind(cleanId(page.id),name,cleanId(rel.id)));
 }
 if(extra) await env.DB.batch([...stmts,...extra]);
 else for(let i=0;i<stmts.length;i+=50) await env.DB.batch(stmts.slice(i,i+50));
}
export async function loadState(env,only=null) {
 const baseNames=[...Object.keys(collectionVars),'pages','nested'],scope=only?'e.ds=?':'e.collection IN ('+baseNames.map(()=>'?').join(',')+')',scopeArgs=only?[only]:baseNames; const [pages,links,schemas]=await env.DB.batch([
  env.DB.prepare('SELECT e.id,e.ds,e.collection,e.payload FROM entities e WHERE '+scope+' ORDER BY e.rowid').bind(...scopeArgs),
  env.DB.prepare('SELECT l.from_id,l.prop,l.to_id FROM entity_links l JOIN entities e ON e.id=l.from_id WHERE '+scope).bind(...scopeArgs),
  env.DB.prepare('SELECT id,payload FROM entity_schemas'),
 ]);
 const rows=new Map((pages.results || []).map(r=>[r.id,{...r,page:JSON.parse(r.payload)}]));
 const rels=new Map();for(const l of links.results || []) {const key=l.from_id+'|'+l.prop;if(!rels.has(key)) rels.set(key,[]);rels.get(key).push(l.to_id);}
 const ids=new Map([...rows].map(([id,r])=>[id,r.page.id]));
 for(const [id,r] of rows) for(const [name,p] of Object.entries(r.page.properties || {})) if(p.type==='relation') {const current=rels.get(id+'|'+name) || [],present=new Set(current),prior=(p.relation || []).map(x=>cleanId(x.id)),known=new Set(prior);p.relation=[...prior.filter(x=>present.has(x)),...current.filter(x=>!known.has(x))].map(x=>({id:ids.get(x) || x}));p.has_more=false;}
 const today=new Date(Date.now()+9*3600000).toISOString().slice(0,10);
 const inWeek=new Date(Date.parse(today+'T00:00:00Z')+7*86400000).toISOString().slice(0,10);
 const successorsById=new Map();
 for(const r of rows.values()) if(r.collection==='tasks') for(const p of r.page.properties?.['先行タスク']?.relation || []) {const key=cleanId(p.id);if(!successorsById.has(key))successorsById.set(key,[]);successorsById.get(key).push(r);}
 for(const r of rows.values()) if(r.collection==='tasks') {
  const p=r.page.properties;
  // D1 に無い先行 (消した・取り込んでいない) は数えない。数えると永久に先行待ちになり、チェーンにも出ない (2026-11-04)
  const blocked=(p['先行タスク']?.relation || []).filter(x=>{const t=rows.get(cleanId(x.id));return t&&t.page.properties?.['完了']?.checkbox!==true;}).length;
  // Reverse edges are also derived so imported one-sided relations remain visible.
  const successors=successorsById.get(cleanId(r.page.id)) || [];
  const successorIds=new Set(successors.map(x=>cleanId(x.page.id))),priorSuccessors=(p['後続タスク']?.relation || []).filter(x=>successorIds.has(cleanId(x.id))),knownSuccessors=new Set(priorSuccessors.map(x=>cleanId(x.id)));
  p['後続タスク']={...(p['後続タスク'] || {}),type:'relation',relation:[...priorSuccessors,...successors.filter(x=>!knownSuccessors.has(cleanId(x.page.id))).map(x=>({id:x.page.id}))],has_more:false};
  p['先行未完了数']={...(p['先行未完了数'] || {}),type:'rollup',rollup:{type:'number',number:blocked}};
  const start=p['開始日']?.date?.start?.slice(0,10),due=p['期日']?.date?.start?.slice(0,10);
  const ready=blocked?'先行待ち':!start||start<=today?'着手可':'待機';
  const excluded=(p['親アイテム']?.relation || []).length>0&&p['種類']?.select?.name==='購入';
  const dueClass=!due?'⑤日付なし':due<today?'①期限切れ':due===today?'②今日':due<=inWeek?'③今週':'④先';
  // 前倒し候補 (2026-11-15): 期日の 7 日窓をやめ、開始日が来ていて (着手可) 期日が今日より後か無いものを全部候補にする。今日できる の入口を開始日基準にするため
  // （画面）の2列は Notion では UTC 基準だった。D1 では JST の値に揃える (2026-10-18)
  for(const [name,value] of Object.entries({'着手可否':ready,'着手可否（画面）':ready,'期限区分':dueClass,'期限区分（画面）':dueClass,'前倒し候補':ready==='着手可'&&!excluded&&(!due||due>today)?'候補':''})) if(name in p || !name.includes('（画面）')) p[name]={...(p[name] || {}),type:'formula',formula:{type:'string',string:value}};
  r.page.url=(env.KAIROS_ORIGIN || '')+'/?page='+r.id;
 }
 // Decisions の式 (検証待ち・判断可否) は取り込み時の値のまま止まるので、ここで JST の今日から計算する (2026-10-18)
 for(const r of rows.values()) if(r.collection==='decisions') {
  const p=r.page.properties || {};
  const state=p['状態']?.select?.name,verify=p['検証日']?.date?.start?.slice(0,10),result=p['検証結果']?.select?.name,start=p['開始日']?.date?.start;
  if('検証待ち' in p) p['検証待ち']={...p['検証待ち'],type:'formula',formula:{type:'string',string:state==='決着'&&verify&&!result&&verify<=today?'検証待ち':''}};
  if('判断可否' in p) p['判断可否']={...p['判断可否'],type:'formula',formula:{type:'string',string:!start||Date.now()>=Date.parse(start.length<=10?start+'T00:00:00+09:00':start)?'判断可':'判断待ち'}};
 }
 for(const r of rows.values()) r.page.url=(env.KAIROS_ORIGIN || '')+'/?page='+cleanId(r.page.id);
 return {rows,schemas:new Map((schemas.results || []).map(r=>[r.id,JSON.parse(r.payload)]))};
}
// The screen starts several requests together. Share one short-lived snapshot to
// avoid parsing the entire archive once per tab-count request in the same isolate.
const snapshots = new WeakMap();
// After the 1s window, reuse the parsed snapshot while a cheap fingerprint of the
// stored rows is unchanged (2026-10-18: a full reload per request made D1 lists ~1s).
// Every write path bumps entities.revision or replaces rows (new rowid), so any write
// from another isolate changes the fingerprint. The JST date is included because
// derived values (期限区分・着手可否・前倒し候補) depend on it. The fingerprint is taken
// before loading, so a write racing the load forces one extra reload, never a stale hit.
// One counter row that every write bumps (see revDB). Reading it costs 1 row, unlike the
// earlier aggregate fingerprint (~15k rows per request), which exhausted the free daily
// read quota on 2026-10-18.
const FINGERPRINT = "SELECT value FROM storage_control WHERE key='rev'";
async function fingerprint(env){const r=await env.DB.prepare(FINGERPRINT).first();if(!r)return null;return String(r.value)+'|'+new Date(Date.now()+9*3600000).toISOString().slice(0,10);}
const WRITE_SQL=/^\s*(INSERT|UPDATE|DELETE|REPLACE|CREATE|DROP|ALTER)\b/i;
const BUMP="INSERT INTO storage_control(key,value) VALUES('rev','1') ON CONFLICT(key) DO UPDATE SET value=CAST(value AS INTEGER)+1";
const revProxies=new WeakMap();
/** Wrap a D1 binding so every write (run() of a write statement, or a batch containing one)
 *  also bumps storage_control.rev in the same batch. Other isolates compare that one row to
 *  decide whether their parsed snapshot is still current. */
export function revDB(db){
 if(!db||db.__rev)return db;
 if(revProxies.has(db))return revProxies.get(db);
 const tag=(st,write)=>new Proxy(st,{get(t,k){
  if(k==='__write')return write;
  if(k==='__raw')return t;
  if(k==='bind')return (...v)=>tag(t.bind(...v),write);
  if(k==='run'&&write)return async()=>{const out=await db.batch([t,db.prepare(BUMP)]);return out[0];};
  const v=t[k];return typeof v==='function'?v.bind(t):v;}});
 const proxy=new Proxy(db,{get(t,k){
  if(k==='__rev')return true;
  if(k==='prepare')return sql=>tag(t.prepare(sql),WRITE_SQL.test(sql)&&!/storage_control/i.test(sql.slice(0,60)));
  if(k==='batch')return async stmts=>{const raw=stmts.map(s=>s?.__raw||s);if(!stmts.some(s=>s?.__write))return t.batch(raw);const out=await t.batch([...raw,t.prepare(BUMP)]);return out.slice(0,raw.length);};
  const v=t[k];return typeof v==='function'?v.bind(t):v;}});
 revProxies.set(db,proxy);return proxy;
}
function requestState(env) {
 const current=snapshots.get(env.DB),now=Date.now();
 if(current&&(current.pending||now-current.at<1000))return current.promise;
 const entry={at:now,pending:true};
 entry.promise=(async()=>{
  const fp=await fingerprint(env).catch(()=>null);
  entry.fp=fp;
  if(fp&&current&&current.fp===fp){entry.reused=true;return current.promise;}
  return loadState(env);
 })();
 snapshots.set(env.DB,entry);
 entry.promise.then(()=>{entry.pending=false;entry.at=Date.now();},()=>snapshots.delete(env.DB));return entry.promise;
}
function invalidate(env){env.__d1State=null;snapshots.delete(env.DB);}
// 2026-11-27: 同時の要求で読取スナップショットを共有するが、作った要求が先に終わる（中断される）と共有の promise は二度と決着せず、
// 以後の要求がすべて「This promise was created by a request that has since ended」で 502 になる（デプロイ直後のリロードで再現）。
// その印を受けたら共有を捨て、この要求で読み直す
const ORPHANED=/request that has since ended|can never settle/i;
async function sharedState(env){
 try{return await (env.__d1State ||= requestState(env));}
 catch(e){if(!ORPHANED.test(String(e&&e.message||e)))throw e;invalidate(env);return await (env.__d1State=requestState(env));}
}

// 2026-10-21 タブ切り替えが遅い件の修正: 一覧系 GET の応答を D1 の storage_control に置き、isolate をまたいで使い回す。
// キーは「全書き込みで進む rev カウンタ + JST の日付」(fingerprint と同じ)。書き込みがあれば自然に外れる。
// 保存するのは「応答を作ったスナップショット自身の fp」で、読むときの現在の fp と一致したものだけ使うので、古い内容が新しい fp の下に残ることはない。
// 2 時間で切れる 🤖 処理中 (aiActive) のような時間依存の値があるため、最大 2 分で必ず作り直す。
// storage_control への書き込みは rev を進めない (WRITE_SQL の例外)。1 回の読み出しは 2 行だけ。
const RESP_MAX_AGE_MS = 120000;
export async function cachedJson(env, key, build, { maxAge = RESP_MAX_AGE_MS, shouldStore = () => true } = {}) {
  if (env.DATA_BACKEND !== 'd1' || !env.DB) return build();
  const ck = 'resp:' + key;
  try {
    const [f, c] = await env.DB.batch([env.DB.prepare(FINGERPRINT), env.DB.prepare('SELECT value FROM storage_control WHERE key=?').bind(ck)]);
    const rev = f.results?.[0]?.value;
    const raw = c.results?.[0]?.value;
    if (rev != null && raw) {
      const fp = String(rev) + '|' + new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
      const a = raw.indexOf('\n'), b = raw.indexOf('\n', a + 1);
      if (a > 0 && b > a && raw.slice(0, a) === fp && Date.now() - Number(raw.slice(a + 1, b)) < maxAge) return JSON.parse(raw.slice(b + 1));
    }
  } catch (e) { /* 読めなければ作り直す */ }
  const data = await build();
  try {
    const sfp = snapshots.get(env.DB)?.fp;
    if (sfp && shouldStore(data)) {
      await env.DB.prepare('INSERT INTO storage_control(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
        .bind(ck, sfp + '\n' + Date.now() + '\n' + JSON.stringify(data)).run();
    }
  } catch (e) { /* 保存できなくても応答は返す */ }
  return data;
}

// 先行チェーン用 (2026-11-04): 1 件だけ SQL で引く。null = D1 に無い。
// d1Notion の /pages/:id は全件スナップショット (約 1.5 万行の解析) を組むので、チェーンを辿るたびに D1 の上限に当たり「確認中…」のまま止まっていた
export async function d1Task(env,id) {
 const key=cleanId(id),row=await env.DB.prepare('SELECT 1 FROM entities WHERE id=?').bind(key).first();
 return row?freshPage(env,key):null;
}
async function freshPage(env,id) {
 const row=await env.DB.prepare('SELECT collection,payload FROM entities WHERE id=?').bind(id).first();
 if(!row)throw new Error('D1 page not found');
 const page=JSON.parse(row.payload),p=page.properties || {};
 const links=(await env.DB.prepare("SELECT l.prop,l.to_id,json_extract(t.payload,'$.id') target_id FROM entity_links l LEFT JOIN entities t ON t.id=l.to_id WHERE l.from_id=? ORDER BY l.rowid").bind(id).all()).results;
 for(const [name,value] of Object.entries(p))if(value.type==='relation') {
  const current=links.filter(l=>l.prop===name),byId=new Map(current.map(l=>[l.to_id,l.target_id || l.to_id])),old=(value.relation || []).map(r=>cleanId(r.id));
  value.relation=[...old.filter(k=>byId.has(k)),...current.map(l=>l.to_id).filter(k=>!old.includes(k))].map(k=>({id:byId.get(k)}));value.has_more=false;
 }
 if(row.collection==='tasks') {
  const blocked=await env.DB.prepare(`SELECT COUNT(*) n FROM entity_links l JOIN entities p ON p.id=l.to_id WHERE l.from_id=? AND l.prop='先行タスク' AND COALESCE(json_extract(p.payload,'$.properties."完了".checkbox'),0)!=1`).bind(id).first();
  const successors=(await env.DB.prepare("SELECT json_extract(e.payload,'$.id') id FROM entity_links l JOIN entities e ON e.id=l.from_id WHERE l.to_id=? AND l.prop='先行タスク' AND e.collection='tasks' ORDER BY l.rowid").bind(id).all()).results;
  const prior=p['後続タスク']?.relation || [],successorMap=new Map(successors.map(r=>[cleanId(r.id),r.id])),known=new Set(prior.map(r=>cleanId(r.id)));
  p['後続タスク']={type:'relation',relation:[...prior.filter(r=>successorMap.has(cleanId(r.id))),...successors.filter(r=>!known.has(cleanId(r.id)))],has_more:false};
  const today=new Date(Date.now()+9*3600000).toISOString().slice(0,10),week=new Date(Date.parse(today+'T00:00:00Z')+7*86400000).toISOString().slice(0,10),start=p['開始日']?.date?.start?.slice(0,10),due=p['期日']?.date?.start?.slice(0,10);
  const ready=blocked.n?'先行待ち':!start||start<=today?'着手可':'待機',excluded=(p['親アイテム']?.relation || []).length>0&&p['種類']?.select?.name==='購入';
  p['先行未完了数']={type:'rollup',rollup:{type:'number',number:blocked.n}};
  for(const [name,value] of Object.entries({'着手可否':ready,'期限区分':!due?'⑤日付なし':due<today?'①期限切れ':due===today?'②今日':due<=week?'③今週':'④先','前倒し候補':ready==='着手可'&&!excluded&&(!due||due>today)?'候補':''}))p[name]={type:'formula',formula:{type:'string',string:value}};
 }
 page.url=(env.KAIROS_ORIGIN || '')+'/?page='+id;return page;
}
function propertyValue(p) {
 if(!p) return null;
 switch(p.type) {
 case 'title':case 'rich_text':return rt(p[p.type]);
 case 'select':case 'status':return p[p.type]?.name ?? null;
 case 'multi_select':return (p.multi_select || []).map(x=>x.name);
 case 'relation':return (p.relation || []).map(x=>cleanId(x.id));
 case 'date':return p.date?.start ?? null;
 case 'formula':return p.formula?.[p.formula.type] ?? null;
 case 'rollup':return p.rollup?.[p.rollup.type] ?? null;
 default:return p[p.type] ?? null;
 }
}
export function matches(page,f) {
 if(!f) return true;
 if(f.and) return f.and.every(x=>matches(page,x));if(f.or) return f.or.some(x=>matches(page,x));
 const type=Object.keys(f).find(k=>k!=='property'&&k!=='timestamp');
 let condition=f[type],value=f.timestamp?page[f.timestamp]:propertyValue(page.properties?.[f.property]);
 if(type==='formula') condition=condition[Object.keys(condition)[0]];
 for(const [op,expected] of Object.entries(condition || {})) {
  const empty=value==null||value===''||(Array.isArray(value)&&!value.length);
  const date=type==='date'||f.timestamp;
  const a=date?String(value || '').slice(0,10):value;
  const b=type==='relation'?cleanId(expected):date?String(expected).slice(0,10):expected;
  let ok;
  switch(op){
   case 'equals':ok=a===b;break;case 'does_not_equal':ok=a!==b;break;
   case 'is_empty':ok=empty===expected;break;case 'is_not_empty':ok=!empty===expected;break;
   case 'contains':ok=Array.isArray(a)?a.includes(b):String(a || '').toLocaleLowerCase().includes(String(b).toLocaleLowerCase());break;
   case 'does_not_contain':ok=Array.isArray(a)?!a.includes(b):!String(a || '').toLocaleLowerCase().includes(String(b).toLocaleLowerCase());break;
   case 'on_or_after':case 'greater_than_or_equal_to':ok=!empty&&a>=b;break;
   case 'on_or_before':case 'less_than_or_equal_to':ok=!empty&&a<=b;break;
   case 'after':case 'greater_than':ok=!empty&&a>b;break;case 'before':case 'less_than':ok=!empty&&a<b;break;
   default:throw new Error('Unsupported D1 filter: '+op);
  }
  if(!ok) return false;
 }
 return true;
}
function paged(items,args) {
 const offset=args.start_cursor?Number(String(args.start_cursor).replace(/^d1:/,'')):0;
 if(!Number.isSafeInteger(offset)||offset<0)throw new Error('Invalid D1 cursor');
 const size=Math.min(100,Math.max(1,Number(args.page_size)||100)),end=offset+size;
 return {object:'list',results:items.slice(offset,end),has_more:end<items.length,next_cursor:end<items.length?'d1:'+end:null};
}
// 2026-10-30: 追加コレクション(bookmark_suggest など)だけを読み書きする要求では、中核 6 DB と pages・nested の全スナップショット(約13MB)を組み立てない。
// 書き込みのたびにスナップショットが捨てられるので、書き込みが続くと 1 要求 8〜10 秒・ときに 40 秒超になり、hatebu_suggest の提案記録が timeout していた。
// 対象行が中核側(collection が中核・pages・nested)なら従来どおり全体を読む。関係先は withRelationTargets が ID で足すので、追加→中核のリレーション書き込みも通る。
async function extraTargetEarly(env,pathname,args,method) {
 let ds=null,coll=null,m;
 if((m=pathname.match(/^\/data_sources\/([^/]+)/)))ds=cleanId(m[1]);
 else if((m=pathname.match(/^\/pages\/([^/]+)$/))){const r=await env.DB.prepare('SELECT ds,collection FROM entities WHERE id=?').bind(cleanId(m[1])).first();if(!r)return null;ds=r.ds || null;coll=r.collection;}
 else if(pathname==='/pages'&&method==='POST'&&!args.parent?.page_id)ds=cleanId(args.parent?.data_source_id || '');
 if(!ds)return null;
 if(coll&&[...Object.keys(collectionVars),'pages','nested'].includes(coll))return null;
 const core=Object.values(collectionVars).map(k=>cleanId(env[k]));
 return core.includes(ds)?null:ds;
}
// 中核以外(sessions など)の行は共有スナップショットに載せず、対象のデータソースを触る要求のときだけ足す (2026-10-20)
async function extraTargetDs(env,state,pathname,args,method) {
 let ds=null,m;
 if((m=pathname.match(/^\/data_sources\/([^/]+)/)))ds=cleanId(m[1]);
 else if((m=pathname.match(/^\/pages\/([^/]+)$/))){const id=cleanId(m[1]);if(state.rows.has(id))return null;ds=(await env.DB.prepare('SELECT ds FROM entities WHERE id=?').bind(id).first())?.ds || null;}
 else if(pathname==='/pages'&&method==='POST')ds=cleanId(args.parent?.data_source_id);
 if(!ds)return null;
 const core=Object.values(collectionVars).map(k=>cleanId(env[k]));
 return core.includes(ds)?null:ds;
}
// 書き込むリレーションの相手が、共有スナップショットに載らない追加コレクション(blog_neta・daily など)にあるとき、
// その行だけ D1 から足す。足さないと相手が存在するのに「Relation target is not migrated」で落ちる (2026-10-26)
async function withRelationTargets(env,state,pathname,args,method) {
 if(!((method==='PATCH'&&/^\/pages\/[^/]+$/.test(pathname))||(method==='POST'&&pathname==='/pages')))return state;
 const missing=new Set();
 for(const p of Object.values(args?.properties || {}))if(p&&Array.isArray(p.relation))for(const rel of p.relation){const id=cleanId(rel?.id || '');if(id&&!state.rows.has(id))missing.add(id);}
 if(!missing.size)return state;
 const ids=[...missing],found=[];
 for(let i=0;i<ids.length;i+=50){const part=ids.slice(i,i+50);const r=await env.DB.prepare('SELECT id,ds,collection,payload FROM entities WHERE id IN ('+part.map(()=>'?').join(',')+')').bind(...part).all();found.push(...(r.results || []));}
 if(!found.length)return state;
 const rows=new Map(state.rows);for(const r of found)rows.set(r.id,{...r,page:JSON.parse(r.payload)});
 return {...state,rows};
}
// ページの下に子ページを作る (知識文書の「PRJ の下に .md を1本足す」書き手のため。2026-10-29)。
// Notion と同じく、親の本文の末尾に child_page ブロックを置き、子ページ自身は collection 'pages' の行になる。
// 開始日の既定 (2026-11-15): 開始日が空のタスクは「できるか未確認」のまま今日できる に素通りしていた。
// 起票口 (画面・MCP・夜間便の REST) のどこから作っても、開始日が無ければ 今日 (期日が過去ならその日) を入れる。完了で作る行は触らない
function taskStartDefault(props,defs){
 if(!defs['開始日']||props['開始日']?.date?.start||props['完了']?.checkbox===true)return props;
 const today=new Date(Date.now()+9*3600000).toISOString().slice(0,10),due=props['期日']?.date?.start?.slice(0,10);
 return {...props,'開始日':{date:{start:due&&due<today?due:today}}};
}
// 開始日が今日 (JST) より後なら、まだ着手できない。人対応・進行中・Mac待ち・空のまま残すと状態と一覧が食い違うので、書き込みの結果がそうなるときは 未着手 にする。
// 待ち・完了・未着手 と、開始日が今日以前・空の行は触らない。空の開始日は taskStartDefault が今日を入れたあとで見るので、起票の既定は変わらない (2026-12-16)
const FUTURE_START_ACTIVE=new Set(['人対応','進行中','Mac待ち']);
function taskFutureStartStatus(props,current,defs){
 if(!defs['ステータス']&&!current?.['ステータス'])return props;
 const start=('開始日' in props)?props['開始日']:current?.['開始日'];
 const ymd=start?.date?.start?String(start.date.start).slice(0,10):'';
 if(!ymd||ymd<=tripleDayJst())return props;
 const st=('ステータス' in props)?(props['ステータス']?.status?.name ?? null):(current?.['ステータス']?.status?.name ?? null);
 if(st==='待ち'||st==='完了'||st==='未着手'||(st&&!FUTURE_START_ACTIVE.has(st)))return props;
 return {...props,'ステータス':{status:{name:'未着手'}}};
}
// 📮 Duet 待ちの印 (2026-12-22)。3 列は必ず一緒に外す
export const duetClear=()=>({'AI渡し先':{select:null},'AI渡し時刻':{date:null},'AI追加指示':{rich_text:[]}});
// 印を外し忘れると Duet が終わったタスクを拾い直すので、「止まる」書き込みならどの口 (画面・MCP・互換 API) から来ても一緒に外す。
// 止まる = 完了・人対応・Mac待ち・待ち にする、または処理中のタスクの AI処理開始 を空にする。
// 順番待ち (AI処理開始 がもともと空) への「空のまま」の書き込みでは外さない。印そのものを書く更新 (渡す・取り消す) には手を出さない
const DUET_STOP=new Set(['完了','人対応','Mac待ち','待ち']);
function taskDuetRelease(props,current){
 if(!current?.['AI渡し先']?.select?.name||'AI渡し先' in props)return props;
 const stop=props['完了']?.checkbox===true||DUET_STOP.has(props['ステータス']?.status?.name)||('AI処理開始' in props&&!props['AI処理開始']?.date?.start&&!!current['AI処理開始']?.date?.start);
 return stop?{...props,...duetClear()}:props;
}
// 📮 Duet の便がタスクを取る。1 文の条件付き UPDATE なので、便が重なっても取れるのは 1 つだけ。
// 取れる = 印が付いていて、未完了で、処理中でない (AI処理開始 が空か、staleMs より前＝前の便が途中で落ちた)。戻り値は取れたか
export async function claimDuet(env,id,{now=Date.now(),staleMs=7200000}={}) {
 const at=new Date(now).toISOString(),P='$.properties.';
 const r=await env.DB.prepare(`UPDATE entities SET payload=json_set(payload,'${P}"AI処理開始"',json(?1),'$.last_edited_time',?2),revision=revision+1 WHERE id=?3 AND collection='tasks' AND json_extract(payload,'${P}"AI渡し先".select.name')='Duet' AND COALESCE(json_extract(payload,'${P}"完了".checkbox'),0)!=1 AND (json_extract(payload,'${P}"AI処理開始".date.start') IS NULL OR julianday(json_extract(payload,'${P}"AI処理開始".date.start'))<=julianday(?4))`)
  .bind(JSON.stringify({type:'date',date:{start:at,end:null,time_zone:null}}),at,cleanId(id),new Date(now-staleMs).toISOString()).run();
 invalidate(env);
 return (r?.meta?.changes ?? 0)>0;
}
async function createChildPage(env,args){
 if(env.D1_READ_ONLY)throw new Error('D1 preview is read only');
 const parent=cleanId(args.parent.page_id);
 const [owner,body]=await env.DB.batch([env.DB.prepare('SELECT payload FROM entities WHERE id=?').bind(parent),env.DB.prepare('SELECT complete FROM entity_bodies WHERE id=?').bind(parent)]);
 const parentPage=owner.results?.[0];
 if(!parentPage)throw new Error('D1 page not found');
 if(!body.results?.[0]?.complete)throw new Error('D1 body has not been migrated');
 const raw=args.properties?.title,list=Array.isArray(raw)?raw:(raw?.title || []);
 const title=normalizeProperty({type:'title',title:list}).title;
 const name=rt(title);if(!name)throw new Error('Child page title required');
 const id=crypto.randomUUID(),key=cleanId(id),now=new Date().toISOString();
 const page={object:'page',id,created_time:now,last_edited_time:now,archived:false,in_trash:false,icon:args.icon || null,parent:{type:'page_id',page_id:JSON.parse(parentPage.payload).id || parent},properties:{title:{id:'title',type:'title',title}},url:'/api/page/'+key};
 const block={object:'block',id,type:'child_page',child_page:{title:name},has_children:true,created_time:now,last_edited_time:now,archived:false};
 const pos=await env.DB.prepare('SELECT COALESCE(MAX(position)+1,0) n FROM entity_children WHERE parent_id=?').bind(parent).first();
 const stmts=[
  env.DB.prepare('INSERT INTO entities(id,ds,collection,payload) VALUES(?,?,?,?)').bind(key,'','pages',JSON.stringify(page)),
  env.DB.prepare('INSERT INTO entity_bodies VALUES(?,1)').bind(key),
  env.DB.prepare('INSERT INTO entity_body_versions VALUES(?,?)').bind(key,now),
  env.DB.prepare('INSERT INTO entity_children VALUES(?,?,?,?)').bind(parent,key,pos?.n ?? 0,JSON.stringify(block)),
  env.DB.prepare("UPDATE entities SET payload=json_set(payload,'$.last_edited_time',?),revision=revision+1 WHERE id=?").bind(now,parent),
  bodyEditStatement(env,parent,now),
  ...blockStatements(env,key,args.children || []).stmts,
 ];
 await env.DB.batch(stmts);
 invalidate(env);
 return freshPage(env,key);
}
export async function d1Notion(env,path,init={}) {
 const url=new URL('https://d1.local'+path),method=init.method || 'GET';
 const args=init.body?JSON.parse(init.body):Object.fromEntries(url.searchParams);
 let state=null; if(!/^\/(blocks\/|search$)/.test(url.pathname)){const xds=await extraTargetEarly(env,url.pathname,args,method);state=xds?await loadState(env,xds):await sharedState(env);}
 if(state)state=await withRelationTargets(env,state,url.pathname,args,method);
 if(env.D1_READ_ONLY&&((method==='PATCH')||(method==='POST'&&url.pathname==='/pages')))throw new Error('D1 preview is read only');
 let m; if(method==='POST'&&url.pathname==='/search'){const q=String(args.query || '').toLowerCase(),dir=args.sort?.direction==='ascending'?'ASC':'DESC';const rows=await env.DB.prepare("SELECT payload FROM entities WHERE COALESCE(json_extract(payload,'$.archived'),0)=0 AND COALESCE(json_extract(payload,'$.in_trash'),0)=0 ORDER BY json_extract(payload,'$.last_edited_time') "+dir+" LIMIT "+(q?5000:1500)).all();const titleOf=p=>Object.values(p.properties || {}).find(v=>v.type==='title')?.title?.map(x=>x.plain_text ?? x.text?.content ?? '').join('') || '';return paged((rows.results || []).map(r=>JSON.parse(r.payload)).filter(p=>!q||titleOf(p).toLowerCase().includes(q)),args);} if((m=url.pathname.match(/^\/data_sources\/([^/]+)(\/query)?$/))) {
  const ds=cleanId(m[1]);
  if(!state.schemas.has(ds))throw new Error('D1 data source is not migrated');
  if(!m[2])return state.schemas.get(ds);
  let rows=[...state.rows.values()].filter(r=>r.ds===ds&&!r.page.archived&&!r.page.in_trash).map(r=>r.page).filter(p=>matches(p,args.filter));
  rows.sort((a,b)=>{for(const s of args.sorts || []) {const x=s.timestamp?a[s.timestamp]:propertyValue(a.properties?.[s.property]),y=s.timestamp?b[s.timestamp]:propertyValue(b.properties?.[s.property]);let cmp=x==null?(y==null?0:1):y==null?-1:typeof x==='number'||typeof x==='boolean'?Number(x)-Number(y):String(x).localeCompare(String(y),'ja');if(cmp)return s.direction==='descending'?-cmp:cmp;}return 0;});
  return paged(rows,args);
 }
 if((m=url.pathname.match(/^\/pages\/([^/]+)$/))) {
  const id=cleanId(m[1]),row=state.rows.get(id);if(!row)throw new Error('D1 page not found');
  if(method==='GET')return row.page;
  if(method!=='PATCH')throw new Error('Unsupported D1 page operation');
  if(row.collection==='roles'&&Object.keys(args.properties || {}).some(k=>k!=='今週の目標'))throw new Error('Roles only allow 今週の目標');
  if(row.collection==='projects'&&Object.keys(args.properties || {}).some(k=>!['ステータス','対応ゴール','完了条件','役割','名前'].includes(k)))throw new Error('Projects only allow ステータス, 対応ゴール, 完了条件, 役割, 名前');
  if(row.collection==='tasks'&&args.properties){const cur=row.page.properties || {},defs=state.schemas.get(row.ds)?.properties || {};args.properties=taskDuetRelease(taskFutureStartStatus(taskDoneTriple(args.properties,cur,defs),cur,defs),cur);}
  const definition=state.schemas.get(row.ds)?.properties || {},stmts=[],paths=[],values=[];
  const okKeys=Object.keys(collectionVars).includes(row.collection)?['properties','icon']:['properties','icon','archived','in_trash'];  for(const key of Object.keys(args))if(!okKeys.includes(key))throw new Error('Unsupported D1 page field: '+key);  for(const k of ['archived','in_trash'])if(k in args){paths.push('?,json(?)');values.push('$.'+k,JSON.stringify(!!args[k]));}
  if('icon' in args){paths.push('?,json(?)');values.push('$.icon',JSON.stringify(args.icon ?? null));}
  for(const [name,input] of Object.entries(args.properties || {})) {
   const p=normalizeProperty(input,definition[name] || row.page.properties?.[name]);
   if(['formula','rollup'].includes(p.type))throw new Error('Computed properties are read only');
   paths.push('?,json(?)');values.push(jsonPath(name),JSON.stringify(p));
   if(p.type==='relation') {
    if(name==='先行タスク') {
     const seen=new Set();
     const visit=target=>{target=cleanId(target);if(target===id)throw new Error('Dependency cycle');if(seen.has(target))return;seen.add(target);for(const r of state.rows.get(target)?.page.properties?.['先行タスク']?.relation || [])visit(r.id);};
     for(const r of p.relation)visit(r.id);
    }
    const reciprocal=definition[name]?.relation?.dual_property?.synced_property_name;
    const targetDS=definition[name]?.relation?.data_source_id;
    stmts.push(env.DB.prepare('DELETE FROM entity_links WHERE from_id=? AND prop=?').bind(id,name));
    if(reciprocal)stmts.push(env.DB.prepare('DELETE FROM entity_links WHERE to_id=? AND prop=?').bind(id,reciprocal));
    for(const rel of p.relation) {
     const target=state.rows.get(cleanId(rel.id));if(!target)throw new Error('Relation target is not migrated');
     if(targetDS&&target.ds!==cleanId(targetDS))throw new Error('Relation data source mismatch');
     stmts.push(env.DB.prepare('INSERT OR IGNORE INTO entity_links VALUES(?,?,?)').bind(id,name,cleanId(rel.id)));
     if(reciprocal) stmts.push(env.DB.prepare('INSERT OR IGNORE INTO entity_links VALUES(?,?,?)').bind(cleanId(rel.id),reciprocal,id));
    }
   }
  }
  if(paths.length)stmts.unshift(env.DB.prepare(`UPDATE entities SET payload=json_set(payload,${paths.join(',')},'$.last_edited_time',?), revision=revision+1 WHERE id=?`).bind(...values,new Date().toISOString(),id));
  if(stmts.length)await env.DB.batch(stmts);
  invalidate(env);
  const fresh=await freshPage(env,id);
  // 人対応 にした時点の本文・子・期日を控える。既に人対応のままの更新では控えを取り直さない (空振り防止 Check B, 2026-12-19)
  const wasHuman=row.page.properties?.['ステータス']?.status?.name==='人対応';
  if(row.collection==='tasks'&&!wasHuman&&fresh?.properties?.['ステータス']?.status?.name==='人対応'&&typeof recordHumanSnap==='function'){try{await recordHumanSnap(env,id);}catch(e){/* 控えは補助 */}}
  return fresh;
 }
 if(path==='/pages'&&method==='POST'&&args.parent?.page_id)return createChildPage(env,args);
 if(path==='/pages'&&method==='POST') {
  const ds=cleanId(args.parent?.data_source_id),definition=state.schemas.get(ds);if(!definition)throw new Error('Unknown D1 data source');
  const taskDs=(await collectionOfSource(env,ds))==='tasks';
  if(args.properties&&taskDs)args.properties=taskDoneTriple(args.properties,null,definition.properties || {});
  if(taskDs)args.properties=taskFutureStartStatus(taskStartDefault(args.properties || {},definition.properties || {}),null,definition.properties || {});
  const props={};for(const [name,def] of Object.entries(definition.properties || {})) {
   const defaults={title:[],rich_text:[],relation:[],multi_select:[],checkbox:false};
   props[name]=normalizeProperty(args.properties?.[name] || {[def.type]:defaults[def.type] ?? null},def);
  }
  const id=crypto.randomUUID(),now=new Date().toISOString();
  const page={object:'page',id,created_time:now,last_edited_time:now,archived:false,in_trash:false,icon:args.icon || null,parent:args.parent,properties:props,url:'/api/page/'+cleanId(id)};
  const coll=(await collectionOfSource(env,ds)) || 'pages';
  const extra=[env.DB.prepare('INSERT INTO entity_bodies VALUES(?,1)').bind(cleanId(id)),env.DB.prepare('INSERT INTO entity_body_versions VALUES(?,?)').bind(cleanId(id),now),...blockStatements(env,cleanId(id),args.children || []).stmts];
  for(const [name,p] of Object.entries(props))if(p.type==='relation')for(const rel of p.relation){const target=state.rows.get(cleanId(rel.id));if(!target)throw new Error('Relation target is not migrated');const reciprocal=definition.properties[name]?.relation?.dual_property?.synced_property_name;if(reciprocal)extra.push(env.DB.prepare('INSERT OR IGNORE INTO entity_links VALUES(?,?,?)').bind(cleanId(rel.id),reciprocal,cleanId(id)));}
  await storePage(env,page,coll,ds,undefined,extra);
  invalidate(env); return freshPage(env,cleanId(id));
 }
 if((m=url.pathname.match(/^\/blocks\/([^/]+)\/children$/))) {
  const parent=cleanId(m[1]);
  const body=await env.DB.prepare('SELECT complete FROM entity_bodies WHERE id=?').bind(parent).first();
  if(!body?.complete)throw new Error('D1 body has not been migrated');
  if(method==='GET'){const rows=await env.DB.prepare('SELECT payload FROM entity_children WHERE parent_id=? ORDER BY position,id').bind(parent).all();const assets=await env.DB.prepare('SELECT id FROM entity_assets WHERE complete=1').all();const saved=new Set((assets.results || []).map(a=>a.id));return paged((rows.results || []).map(r=>{const b=JSON.parse(r.payload);if(saved.has(cleanId(b.id))) {const v=b[b.type],href=(env.KAIROS_ORIGIN || '')+'/api/storage/files/'+cleanId(b.id);if(v.file)v.file.url=href;else v.external={url:href};}return b;}),args);}
  if(method==='PATCH') {
   const kids=args.children || [];const pre=[];let start=null;const afterId=args.after?cleanId(args.after):null;
   if(afterId){const ar=await env.DB.prepare('SELECT position FROM entity_children WHERE parent_id=? AND id=?').bind(parent,afterId).first();if(!ar)throw new Error('after block not found');start=ar.position+1;pre.push(env.DB.prepare('UPDATE entity_children SET position=position+? WHERE parent_id=? AND position>?').bind(kids.length,parent,ar.position));}
   const {blocks,stmts}=blockStatements(env,parent,kids,start);
   const now=new Date().toISOString();
   // ページ行の更新を batch の先頭にする。これで書き込みロックを取ってから position を決めるので、同時の末尾追記は重ならない。after の挿入位置はこれまで通り指定ブロックの直後。
   stmts.unshift(env.DB.prepare("UPDATE entities SET payload=json_set(payload,'$.last_edited_time',?),revision=revision+1 WHERE id=?").bind(now,parent),...pre);
   stmts.push(bodyEditStatement(env,parent,now));
   await env.DB.batch(stmts);
   invalidate(env);
   return {results:blocks};
  }
 }
 // ブロックの更新では last_edited_by を消す。Kairos は書いた人を知らないので、取り込み時の Notion の人に編集を付けない (2026-10-29)
 if(method==='PATCH'&&(m=url.pathname.match(/^\/blocks\/([^/]+)$/))){const id=cleanId(m[1]);const row=await env.DB.prepare('SELECT parent_id,payload FROM entity_children WHERE id=?').bind(id).first();if(!row)throw new Error('block not found');if(args.archived===true||args.in_trash===true)return d1Notion(env,url.pathname,{method:'DELETE'});const b=JSON.parse(row.payload);for(const key of Object.keys(args))if(key!==b.type&&key!=='archived'&&key!=='in_trash')throw new Error('Unsupported D1 block field: '+key);if(!args[b.type])throw new Error('Block type '+b.type+' content required');const now=new Date().toISOString();const next=normalizeBlock({...b,[b.type]:{...b[b.type],...args[b.type]}});next.last_edited_time=now;delete next.last_edited_by;await env.DB.batch([bodyEditStatement(env,id,now),env.DB.prepare('UPDATE entity_children SET payload=? WHERE id=?').bind(JSON.stringify(next),id),env.DB.prepare("UPDATE entities SET payload=json_set(payload,'$.last_edited_time',?),revision=revision+1 WHERE id=?").bind(now,row.parent_id)]);invalidate(env);return next;} if(method==='DELETE'&&(m=url.pathname.match(/^\/blocks\/([^/]+)$/))){const id=cleanId(m[1]);const row=await env.DB.prepare('SELECT parent_id,payload FROM entity_children WHERE id=?').bind(id).first();if(!row)throw new Error('block not found');const now=new Date().toISOString();await env.DB.batch([bodyEditStatement(env,id,now),env.DB.prepare('WITH RECURSIVE d(id) AS (SELECT ?1 UNION SELECT c.id FROM entity_children c JOIN d ON c.parent_id=d.id) DELETE FROM entity_children WHERE id IN (SELECT id FROM d)').bind(id),env.DB.prepare("UPDATE entities SET payload=json_set(payload,'$.last_edited_time',?),revision=revision+1 WHERE id=?").bind(now,row.parent_id)]);invalidate(env);return {...JSON.parse(row.payload),archived:true};}
 throw new Error('Unsupported D1 operation: '+method+' '+url.pathname);
}

export async function storageRoute(req,env,url,json) {
 const path=url.pathname,ctx={calls:0};
 if(path==='/api/storage/agent')return json({backend:env.DATA_BACKEND || 'notion',authentication:'Existing Kairos HttpOnly cookie or Authorization: Bearer APP_TOKEN. Never put credentials in URLs or prompts.',sources:'/api/storage/sources',read:'GET /api/data/pages/:id',query:'POST /api/data/data_sources/:id/query',update:'PATCH /api/data/pages/:id {properties:{...}}',create:'POST /api/data/pages {parent:{data_source_id},properties:{...}}',body:'GET or PATCH /api/data/blocks/:id/children; PATCH appends Notion-shaped blocks. PATCH /api/data/blocks/:id replaces one block\'s content; DELETE /api/data/blocks/:id removes it',rules:['Do not update Notion: D1 is the source of truth.','Complete tasks through POST /api/tasks/:id/done so completion date and status are set together.','Use POST /api/tasks/:id/restore for undo.','Preserve existing body and reasons. Never claim an operation succeeded unless the API succeeded.','Roles: change 今週の目標 only. Projects: change ステータス, 対応ゴール, 完了条件, 役割, 名前 and the body (append, or replace one block\'s text with PATCH /api/data/blocks/:id). After updating or closing a task, update the related project body (candidate list, progress) too.','Task 説明 is exactly two lines: "なぜ: …" / "何を: …" (put 留意 on the 何を line). Put sources, evidence, steps and progress in the body (children), never in 説明. Exceptions are lines that Kairos or batch jobs read and write: the 完了/見送り/重複/待ち reason line, [棚卸し …] markers, and a dedupe key such as スレッド URL or wallet_txn:<id>.','Subtasks (rules.md §5-2): when updating or creating a task, split it without asking if any applies: steps need different 実行環境/担当/places; it mixes the human\'s turns with AI turns; it waits in the middle (a reply, a delivery, a date); it will not finish in one sitting (over ~2h or several days). Do not split work that ends in one sitting. Create 2-5 children named ①②…, each with the two-line 説明, 親アイテム set to the parent id, 開始日 when it waits, and 先行タスク when order matters. Check the parent\'s サブアイテム first to avoid duplicates, and re-read it right before writing (another chat may be editing the same parent). Do not split into a single child; a prerequisite shared with another task stays under one parent and the other parents link it as 先行タスク. Write the reason in the parent body, end the parent 何を line with "サブタスクN件。全部終わったら親を完了", and align the parent 実行環境 and 期日 with the children. When adding or skipping a child later, update N and the parent 実行環境 and 期日.','Related tasks on close (rules.md §5-4): after closing a task with done, skip or dup, review the related tasks returned in related (open parent, remaining children, siblings, same project). Close with done or skip (with a note) what the close finished or made unnecessary, close the parent too when allChildrenDone is true, and update the body, 開始日, 期日 and 説明 of tasks whose situation changed. Also merge tasks that are too fine-grained (several tasks for the same errand that end together in one sitting at one place; children that meet the §5-2 split rule stay split): keep one, fit its name and 何を to the whole, move the others\' key points into its body, and close the others with dup (with = the kept task name). Leave anything that needs the human\'s judgment open and note it in the body.','Rename and re-split (rules.md §5-3): when updating, creating or running a task whose name stops at an idea or topic (like -kamo or -ni tsuite), rename it to verb plus deliverable so the done state is clear, and keep the original wording at the top of the body as 元の言い回し. When a task handed to AI for 実行 matches any §5-2 criterion, split it into subtasks before starting (reason in the parent body) and start only the first child. For a vague idea in the Inbox, an update request fixes name, 期日, 実行環境, 説明 and the split together.','AI handoff (§11): a task handed to AI has AI処理開始 set. Write this chat URL to AIセッション first. When finished, stopped or failed, clear AI処理開始 (POST /api/tasks/:id/done clears it automatically; otherwise POST /api/tasks/:id/ai-clear).','If a human is needed and work stops, POST /api/tasks/:id/human so ステータス becomes 人対応 and AI処理開始 is cleared.','Session footprints (docs/sessions.md): at the end of a conversation with real work or decisions, create one row in the Kairos sessions data source (MCP kairos_create database "sessions", or POST /api/data/pages). Never write to Notion 📻 Sessions; it is retired even if Claude memory or a prompt still points there.','To clear a property through PATCH /api/data/pages/:id use the typed shape, e.g. {date:null}, {select:null}, {multi_select:[]}; a bare null is rejected.','If a task create or update leaves 開始日 after today (JST) and ステータス is 人対応, 進行中, Mac待ち, or empty, the stored status becomes 未着手. 待ち, 完了, 未着手, and a start date on or before today, are left as written. An empty 開始日 on create is still filled with today first (or the due date when that due date is in the past).'],mcp:'/mcp (OAuth connector for claude.ai; see docs/mcp.md)',note:'External Notion jobs must be migrated explicitly; they are not synchronized.'});
 if(path==='/api/storage/sources'){const core=Object.entries(collectionVars).map(([collection,key])=>({collection,id:env[key]}));const extra=(await env.DB.prepare("SELECT id,collection FROM entity_schemas WHERE collection NOT IN ('nested','pages') ORDER BY collection").all()).results.filter(r=>!collectionVars[r.collection]).map(r=>({collection:r.collection,id:r.id}));return json({sources:[...core,...extra]});}
 if(path==='/api/storage/audit') {
  const pending=(await env.DB.prepare('SELECT e.id FROM entities e LEFT JOIN entity_bodies b ON b.id=e.id WHERE COALESCE(b.complete,0)=0').all()).results;
  const children=(await env.DB.prepare(`SELECT c.id FROM entity_children c LEFT JOIN entity_bodies b ON b.id=c.id WHERE json_extract(c.payload,'$.has_children')=1 AND json_extract(c.payload,'$.type') NOT IN ('child_page','child_database') AND COALESCE(b.complete,0)=0`).all()).results;
  const partial=(await env.DB.prepare(`SELECT DISTINCT e.id FROM entities e,json_each(e.payload,'$.properties') p WHERE json_extract(p.value,'$.type')='relation' AND json_extract(p.value,'$.has_more')=1`).all()).results;
  const assets=(await env.DB.prepare(`SELECT c.id FROM entity_children c LEFT JOIN entity_assets a ON a.id=c.id WHERE json_extract(c.payload,'$.type') IN ('pdf','file','image','audio','video') AND COALESCE(a.complete,0)=0`).all()).results;
  const outdated=(await env.DB.prepare(`SELECT e.id FROM entities e LEFT JOIN entity_body_versions b ON b.id=e.id WHERE b.updated IS NULL OR b.updated!=json_extract(e.payload,'$.last_edited_time')`).all()).results;
  const sources=(await env.DB.prepare('SELECT collection,COUNT(*) n FROM entities GROUP BY collection').all()).results;
  const state=await requestState(env),formulaDiffs=[];
  for(const [id,row] of state.rows)if(row.collection==='tasks') {const original=JSON.parse(row.payload).properties || {},fields=['着手可否','期限区分','前倒し候補','先行未完了数'].filter(name=>propertyValue(original[name])!==propertyValue(row.page.properties[name]));if(fields.length)formulaDiffs.push({id,fields});}
  return json({backend:env.DATA_BACKEND || 'notion',sources,pendingRoots:pending.map(r=>r.id),pendingChildren:children.map(r=>r.id),partialRelations:partial.map(r=>r.id),pendingAssets:assets.map(r=>r.id),outdatedBodies:outdated.map(r=>r.id),formulaDiffs,ready:![pending,children,partial,assets,outdated].some(a=>a.length)});
 }
 const fileMatch=path.match(/^\/api\/storage\/files\/([a-f0-9]{32})$/);
 if(fileMatch&&req.method==='GET') {
  const asset=await env.DB.prepare('SELECT * FROM entity_assets WHERE id=? AND complete=1').bind(fileMatch[1]).first();
  if(!asset)return json({error:'file not found'},404);
  let part=0;
  const stream=new ReadableStream({async pull(controller){try{const row=await env.DB.prepare('SELECT bytes FROM entity_asset_chunks WHERE id=? AND part=?').bind(fileMatch[1],part++).first();if(!row){controller.close();return;}controller.enqueue(new Uint8Array(row.bytes));}catch(e){controller.error(e);}}});
  return new Response(stream,{headers:{'Content-Type':asset.mime || 'application/octet-stream','Content-Length':String(asset.size),'Content-Disposition':"attachment; filename*=UTF-8''"+encodeURIComponent(asset.name || 'attachment'),'X-Content-Type-Options':'nosniff','Cache-Control':'private, no-store'}});
 }
 if(path==='/api/storage/status') {
  const counts=await env.DB.prepare('SELECT collection,COUNT(*) n FROM entities GROUP BY collection').all();
  const bodies=await env.DB.prepare('SELECT complete,COUNT(*) n FROM entity_bodies GROUP BY complete').all();
  const ids=url.searchParams.has('manifest')?(await env.DB.prepare('SELECT id FROM entities ORDER BY id').all()).results.map(r=>r.id):undefined;
  const pending=(await env.DB.prepare('SELECT e.id FROM entities e LEFT JOIN entity_bodies b ON b.id=e.id WHERE COALESCE(b.complete,0)=0').all()).results.length;
  return json({backend:env.DATA_BACKEND || 'notion',entities:counts.results,bodies:bodies.results,pending,ids});
 }
 if(path==='/api/storage/knowledge-begin' || path==='/api/storage/knowledge-end')return knowledgeRefreshRoute(req,env,url,json);
 // 追加コレクションの未取得の入れ子だけを取る口 (親の本文は消さない。src/nested.js、2026-11-01)
 if(path==='/api/storage/nested-pending' || path==='/api/storage/capture-nested')return nestedRoute(req,env,url,json);
 let knowledgeOk=false;
 if(env.DATA_BACKEND==='d1') {
  // 切替後も中核6つは取り込み禁止(D1 側の更新を Notion で上書きしないため)。追加コレクションの取り込みだけ許す。
  // 例外は知識文書の早送り (knowledge-begin で門を通った文書の中だけ。src/knowledge.js、2026-10-29)。
  const qc=url.searchParams.get('coll'),qid=cleanId(url.searchParams.get('id'));
  const extraOk=req.method==='POST' && (((path==='/api/storage/capture' || path==='/api/storage/capture-source') && isExtraName(qc)) || (path==='/api/storage/capture-body' && await isExtraEntity(env,qid)) || (path==='/api/storage/capture-asset' && await extraAssetAllowed(env,qid)));
  knowledgeOk=!extraOk && req.method==='POST' && ['/api/storage/capture-body','/api/storage/capture-page','/api/storage/capture-asset'].includes(path) && await knowledgeCaptureAllowed(env,path,qid);
  if(!extraOk&&!knowledgeOk)return json({error:'Migration is disabled after D1 cutover'},409);
 }
 if(req.method!=='POST')return json({error:'POST required'},405);
 if(path==='/api/storage/init'){await initD1(env);return json({ok:true});}
 if(path==='/api/storage/complete-empty') {
  const condition=`FROM entities e JOIN docs d ON d.id=e.id WHERE d.body_status='done' AND json_extract(d.conv,'$.blocks')=0 AND d.updated=json_extract(e.payload,'$.last_edited_time')`;
  await env.DB.batch([env.DB.prepare('INSERT OR IGNORE INTO entity_bodies SELECT e.id,1 '+condition),env.DB.prepare('INSERT OR IGNORE INTO entity_body_versions SELECT e.id,d.updated '+condition)]);
  return json({ids:(await env.DB.prepare('SELECT e.id '+condition).all()).results.map(r=>r.id)});
 }
 const coll=url.searchParams.get('coll'),extraDs=url.searchParams.get('ds'),id=cleanId(url.searchParams.get('id')),ds=collectionVars[coll]?env[collectionVars[coll]]:(isExtraName(coll)&&/^[a-f0-9-]{32,36}$/i.test(extraDs || '')?cleanId(extraDs):undefined);
 if(path==='/api/storage/capture') {
  if(!ds)return json({error:'Invalid collection'},400);  if(!collectionVars[coll]){const known=await collectionOfSource(env,ds);if(known&&known!==coll)return json({error:'Source already registered as '+known},409);}
  if(!url.searchParams.get('cursor')) {
   const definition=await nget(env,ctx,'/data_sources/'+ds);
   await env.DB.prepare('INSERT OR REPLACE INTO entity_schemas VALUES(?,?,?)').bind(cleanId(ds),coll,JSON.stringify(definition)).run();
  }
  const data=await nget(env,ctx,'/data_sources/'+ds+'/query',{method:'POST',body:JSON.stringify({page_size:25,...(url.searchParams.get('cursor')?{start_cursor:url.searchParams.get('cursor')}:{})})});
  const ids=data.results.map(p=>cleanId(p.id));
  const old=ids.length?new Map((await env.DB.prepare('SELECT id,ds,collection,payload FROM entities WHERE id IN ('+ids.map(()=>'?').join(',')+')').bind(...ids).all()).results.map(r=>[r.id,r])):new Map();
  for(const page of data.results || []) {await completeRelations(env,ctx,page);await storePage(env,page,coll,ds,old.get(cleanId(page.id)));}
  return json({n:data.results.length,next:data.has_more?data.next_cursor:null});
 }
 if(path==='/api/storage/capture-page') {
  const page=await completeRelations(env,ctx,await nget(env,ctx,'/pages/'+id));
  const source=page.parent?.data_source_id || '',existing=await env.DB.prepare('SELECT collection FROM entities WHERE id=?').bind(id).first(),collection=(await collectionOfSource(env,source)) || existing?.collection || 'pages';
  await storePage(env,page,collection,source);
  if(knowledgeOk)await knowledgeAfterCapturePage(env,id,collection);
  if(id===cleanId(env.PRESENCE_PAGE_ID))await env.DB.prepare("INSERT OR REPLACE INTO storage_control VALUES('presence_page_id',?)").bind(id).run();
  return json({id:page.id});
 }
 if(path==='/api/storage/capture-database') {
  const database=await nget(env,ctx,'/databases/'+id);
  await env.DB.prepare('INSERT OR REPLACE INTO entity_databases VALUES(?,?)').bind(id,JSON.stringify(database)).run();
  return json({sources:(database.data_sources || []).map(s=>s.id)});
 }
 if(path==='/api/storage/capture-source') {
  const source=url.searchParams.get('ds');
  if(!/^[a-f0-9-]{32,36}$/i.test(source || ''))return json({error:'Invalid source'},400);
  const wanted=url.searchParams.get('coll'),known=await collectionOfSource(env,source);if(wanted&&!isExtraName(wanted)&&wanted!==known)return json({error:'Invalid collection name'},400);if(wanted&&known&&wanted!==known)return json({error:'Source already registered as '+known},409);const collection=known||(wanted&&isExtraName(wanted)?wanted:'nested');
  if(!url.searchParams.get('cursor')){const definition=await nget(env,ctx,'/data_sources/'+source);await env.DB.prepare('INSERT OR REPLACE INTO entity_schemas VALUES(?,?,?)').bind(cleanId(source),collection,JSON.stringify(definition)).run();}
  const data=await nget(env,ctx,'/data_sources/'+source+'/query',{method:'POST',body:JSON.stringify({page_size:25,...(url.searchParams.get('cursor')?{start_cursor:url.searchParams.get('cursor')}:{})})});
  for(const page of data.results || []){await completeRelations(env,ctx,page);await storePage(env,page,collection,source);}
  return json({ids:data.results.map(p=>p.id),next:data.has_more?data.next_cursor:null});
 }
 if(path==='/api/storage/capture-asset') {
  const row=await env.DB.prepare('SELECT payload FROM entity_children WHERE id=? LIMIT 1').bind(id).first();
  if(!row)return json({error:'Unknown block'},404);
  let block=JSON.parse(row.payload);
  if(block[block.type]?.file) {block=await nget(env,ctx,'/blocks/'+id);await env.DB.prepare('UPDATE entity_children SET payload=? WHERE id=?').bind(JSON.stringify(block),id).run();}
  const value=block[block.type],source=value?.file?.url || value?.external?.url;
  const allowed=u=>u.protocol==='https:'&&['amazonaws.com','notion.so','notion-static.com','notionusercontent.com'].some(h=>u.hostname===h||u.hostname.endsWith('.'+h));
  let target=new URL(source);
  if(!allowed(target))return json({error:'External attachment needs separate review'},409);
  // Workers reject redirect:'error'. Follow at most 3 redirects by hand and keep every hop on the allowed hosts (2026-10-18).
  let response;
  for(let hop=0;;hop++){
   response=await fetch(target,{redirect:'manual'});
   if(response.status<300||response.status>=400)break;
   const next=response.headers.get('location');
   if(!next||hop>=3)throw new Error('Attachment redirect not followed: '+response.status);
   target=new URL(next,target);
   if(!allowed(target))return json({error:'Attachment redirected to an unreviewed host'},409);
  }
  if(!response.ok)throw new Error('Attachment download failed: '+response.status);
  const reader=response.body.getReader();let size=0,part=0;
  await env.DB.batch([env.DB.prepare('INSERT OR REPLACE INTO entity_assets VALUES(?,?,?,?,0)').bind(id,response.headers.get('content-type'),0,value.name || block.type),env.DB.prepare('DELETE FROM entity_asset_chunks WHERE id=?').bind(id)]);
  while(true){const {value:chunk,done}=await reader.read();if(done)break;size+=chunk.byteLength;if(size>32*1024*1024){await reader.cancel();throw new Error('Attachment exceeds 32 MiB');}for(let offset=0;offset<chunk.byteLength;offset+=128*1024){const bytes=chunk.slice(offset,offset+128*1024);await env.DB.prepare('INSERT INTO entity_asset_chunks VALUES(?,?,?)').bind(id,part++,bytes.buffer).run();}}
  await env.DB.prepare('UPDATE entity_assets SET complete=1,size=? WHERE id=?').bind(size,id).run();
  return json({id,size,parts:part});
 }
 if(path==='/api/storage/capture-body') {
  if(!/^[a-f0-9]{32}$/.test(id))return json({error:'Invalid id'},400);
  const cursor=url.searchParams.get('cursor');
  if(!cursor) {
   const row=await env.DB.prepare('SELECT e.payload,d.updated,d.conv,d.body_status FROM entities e LEFT JOIN docs d ON d.id=e.id WHERE e.id=?').bind(id).first();
   if(row&&row.body_status==='done'&&JSON.parse(row.conv || '{}').blocks===0&&row.updated===JSON.parse(row.payload).last_edited_time) {
    await env.DB.batch([env.DB.prepare('INSERT OR REPLACE INTO entity_bodies VALUES(?,1)').bind(id),env.DB.prepare('INSERT OR REPLACE INTO entity_body_versions VALUES(?,?)').bind(id,row.updated)]);
    return json({n:0,next:null,children:[],pages:[],assets:[],databases:[],emptyVerified:true});
   }
  }
  if(!cursor){const e=await env.DB.prepare('SELECT payload FROM entities WHERE id=?').bind(id).first();await env.DB.batch([env.DB.prepare('DELETE FROM entity_children WHERE parent_id=?').bind(id),env.DB.prepare('INSERT OR REPLACE INTO entity_bodies VALUES(?,0)').bind(id),env.DB.prepare('INSERT OR REPLACE INTO entity_body_versions VALUES(?,?)').bind(id,e?JSON.parse(e.payload).last_edited_time:null)]);}
  const prior=await env.DB.prepare('SELECT COUNT(*) n FROM entity_children WHERE parent_id=?').bind(id).first();
  const data=await nget(env,ctx,`/blocks/${id}/children?page_size=100${cursor?'&start_cursor='+encodeURIComponent(cursor):''}`);
  const stmts=(data.results || []).map((b,i)=>env.DB.prepare('INSERT OR REPLACE INTO entity_children VALUES(?,?,?,?)').bind(id,cleanId(b.id),prior.n+i,JSON.stringify(b)));
  if(!data.has_more)stmts.push(env.DB.prepare('UPDATE entity_bodies SET complete=1 WHERE id=?').bind(id));
  for(let i=0;i<stmts.length;i+=50)await env.DB.batch(stmts.slice(i,i+50));
  return json({n:data.results.length,next:data.has_more?data.next_cursor:null,children:data.results.filter(b=>b.has_children&&!['child_page','child_database'].includes(b.type)).map(b=>b.id),pages:data.results.filter(b=>b.type==='child_page').map(b=>b.id),assets:data.results.filter(b=>['pdf','file','image','audio','video'].includes(b.type)).map(b=>b.id),databases:data.results.filter(b=>b.type==='child_database').map(b=>b.id)});
 }
 return json({error:'not found'},404);
}
