import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import assert from 'node:assert/strict';
import {initD1,d1Notion} from '../src/d1.js';
// 開始日が今日 (JST) より後なのに 人対応・進行中・Mac待ち・空 で残る書き込みを、作成と更新の層で 未着手 にする (2026-12-16)
async function setup(t){
 const sql=new DatabaseSync(':memory:');t.after(()=>sql.close());
 const DB={prepare(query){let args=[];return {bind(...v){args=v;return this;},async run(){return sql.prepare(query).run(...args);},async all(){return {results:sql.prepare(query).all(...args)};},async first(){return sql.prepare(query).get(...args)||null;}};},async batch(stmts){sql.exec('BEGIN');try{const out=[];for(const s of stmts)out.push(await s.all());sql.exec('COMMIT');return out;}catch(e){sql.exec('ROLLBACK');throw e;}}};
 const ds='d'.repeat(32),pds='e'.repeat(32);
 const env={DB,TASKS_DATA_SOURCE_ID:ds,PROJECTS_DATA_SOURCE_ID:pds,KAIROS_ORIGIN:'https://kairos.test'};
 await initD1(env);
 const props={名前:{id:'title',type:'title'},完了:{id:'done',type:'checkbox'},完了日:{id:'dd',type:'date'},ステータス:{id:'st',type:'status'},開始日:{id:'sd',type:'date'},期日:{id:'due',type:'date'}};
 sql.prepare('INSERT INTO entity_schemas VALUES(?,?,?)').run(ds,'tasks',JSON.stringify({properties:props}));
 sql.prepare('INSERT INTO entity_schemas VALUES(?,?,?)').run(pds,'projects',JSON.stringify({properties:{名前:{id:'title',type:'title'},ステータス:{id:'st',type:'status'},開始日:{id:'sd',type:'date'}}}));
 t.mock.method(globalThis,'fetch',()=>{throw new Error('Notion must not be called');});
 const call=(path,method,body)=>d1Notion({...env},path,{method,...(body?{body:JSON.stringify(body)}:{})});
 const create=(fields,source=ds)=>call('/pages','POST',{parent:{data_source_id:source},properties:{名前:{title:[{text:{content:'検証'}}]},...fields}});
 const patch=(id,fields)=>call('/pages/'+id,'PATCH',{properties:fields});
 return {create,patch,sql};
}
const jstToday=()=>new Date(Date.now()+9*3600e3).toISOString().slice(0,10);
const addDays=(ymd,n)=>new Date(Date.parse(ymd+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);
const st=p=>p.properties.ステータス?.status?.name ?? null;
const start=p=>p.properties.開始日?.date?.start ?? null;
const FUTURE='2099-04-01';

test('作成: 未来の開始日と着手中のステータスは 未着手 になる',async t=>{
 const {create}=await setup(t);
 const today=jstToday();
 for(const name of ['人対応','進行中','Mac待ち'])assert.equal(st(await create({ステータス:{status:{name}},開始日:{date:{start:FUTURE}}})),'未着手',name);
 assert.equal(st(await create({開始日:{date:{start:FUTURE}}})),'未着手','空のステータス');
 assert.equal(st(await create({ステータス:{status:null},開始日:{date:{start:FUTURE}}})),'未着手','status:null');
 assert.equal(st(await create({ステータス:{status:{name:'進行中'}},開始日:{date:{start:addDays(today,1)+'T09:00:00+09:00'}}})),'未着手','翌日の日時');
});
test('作成: 待ち・完了・未着手 と、今日以前の開始日は触らない。空の開始日は今日のまま',async t=>{
 const {create}=await setup(t);
 const today=jstToday();
 assert.equal(st(await create({ステータス:{status:{name:'待ち'}},開始日:{date:{start:FUTURE}}})),'待ち');
 assert.equal(st(await create({ステータス:{status:{name:'未着手'}},開始日:{date:{start:FUTURE}}})),'未着手');
 const done=await create({ステータス:{status:{name:'完了'}},開始日:{date:{start:FUTURE}}});
 assert.equal(st(done),'完了');
 assert.equal(done.properties.完了.checkbox,true,'完了の 3 点は維持');
 assert.equal(start(done).slice(0,10),FUTURE,'完了行の開始日は既定で埋めない');
 for(const day of [today,addDays(today,-1),today+'T18:00:00+09:00'])assert.equal(st(await create({ステータス:{status:{name:'人対応'}},開始日:{date:{start:day}}})),'人対応',day);
 const empty=await create({ステータス:{status:{name:'進行中'}}});
 assert.equal(start(empty).slice(0,10),today,'空なら今日');
 assert.equal(st(empty),'進行中','今日に揃えた開始日ではステータスを変えない');
 const pastDue=await create({ステータス:{status:{name:'Mac待ち'}},期日:{date:{start:'2020-01-02'}}});
 assert.equal(start(pastDue).slice(0,10),'2020-01-02','期日が過去ならその日');
 assert.equal(st(pastDue),'Mac待ち');
});
test('更新: 開始日だけを未来へ送ると着手中のステータスが 未着手 になる',async t=>{
 const {create,patch}=await setup(t);
 const today=jstToday();
 for(const name of ['人対応','進行中','Mac待ち']){
  const row=await create({ステータス:{status:{name}},開始日:{date:{start:today}}});
  assert.equal(st(row),name);
  const next=await patch(row.id,{開始日:{date:{start:FUTURE}}});
  assert.equal(st(next),'未着手',name);
  assert.equal(start(next).slice(0,10),FUTURE);
 }
 const keep=await create({ステータス:{status:{name:'待ち'}},開始日:{date:{start:today}}});
 assert.equal(st(await patch(keep.id,{開始日:{date:{start:FUTURE}}})),'待ち');
 const untouched=await create({ステータス:{status:{name:'未着手'}},開始日:{date:{start:today}}});
 assert.equal(st(await patch(untouched.id,{開始日:{date:{start:FUTURE}}})),'未着手');
 const closed=await create({ステータス:{status:{name:'完了'}}});
 const moved=await patch(closed.id,{開始日:{date:{start:FUTURE}}});
 assert.equal(st(moved),'完了');
 assert.equal(moved.properties.完了.checkbox,true);
});
test('更新: 未来日のタスクへステータスだけを書いても着手中には残さない',async t=>{
 const {create,patch}=await setup(t);
 const today=jstToday();
 const row=await create({ステータス:{status:{name:'未着手'}},開始日:{date:{start:FUTURE}}});
 for(const name of ['人対応','進行中','Mac待ち'])assert.equal(st(await patch(row.id,{ステータス:{status:{name}}})),'未着手',name);
 assert.equal(st(await patch(row.id,{ステータス:{status:null}})),'未着手','空への更新');
 assert.equal(st(await patch(row.id,{ステータス:{status:{name:'待ち'}}})),'待ち');
 assert.equal(st(await patch(row.id,{ステータス:{status:{name:'未着手'}}})),'未着手');
 const closed=await patch(row.id,{ステータス:{status:{name:'完了'}}});
 assert.equal(st(closed),'完了');
 assert.equal(closed.properties.完了.checkbox,true);
 const back=await create({ステータス:{status:{name:'人対応'}},開始日:{date:{start:FUTURE}}});
 const todayAgain=await patch(back.id,{開始日:{date:{start:today}},ステータス:{status:{name:'進行中'}}});
 assert.equal(start(todayAgain).slice(0,10),today);
 assert.equal(st(todayAgain),'進行中','今日に戻した更新は進行中のまま');
 const cleared=await create({ステータス:{status:{name:'人対応'}},開始日:{date:{start:today}}});
 const gone=await patch(cleared.id,{開始日:{date:null}});
 assert.equal(start(gone),null);
 assert.equal(st(gone),'人対応','開始日を空にする更新ではステータスを変えない');
});
test('更新: 開始日もステータスも書かない部分更新でも、結果が食い違うなら 未着手 にする',async t=>{
 const {create,patch,sql}=await setup(t);
 const row=await create({ステータス:{status:{name:'人対応'}}});
 const key=row.id.replace(/-/g,'');
 const page=JSON.parse(sql.prepare('SELECT payload FROM entities WHERE id=?').get(key).payload);
 page.properties.開始日={id:'sd',type:'date',date:{start:FUTURE}};
 page.properties.ステータス={id:'st',type:'status',status:{name:'人対応'}};
 sql.prepare('UPDATE entities SET payload=? WHERE id=?').run(JSON.stringify(page),key);
 const next=await patch(row.id,{期日:{date:{start:'2099-05-01'}}});
 assert.equal(start(next).slice(0,10),FUTURE);
 assert.equal(st(next),'未着手');
 const waiting=await create({ステータス:{status:{name:'待ち'}},開始日:{date:{start:FUTURE}}});
 assert.equal(st(await patch(waiting.id,{期日:{date:{start:'2099-05-02'}}})),'待ち');
});
test('JST の日付境界: UTC では前日でも JST の今日は未来扱いしない',async t=>{
 const {create,patch}=await setup(t);
 const real=Date.now;
 t.after(()=>{Date.now=real;});
 // 2026-12-16 15:30 UTC = 2026-12-17 00:30 JST
 Date.now=()=>Date.parse('2026-12-16T15:30:00.000Z');
 const onDay=await create({ステータス:{status:{name:'進行中'}},開始日:{date:{start:'2026-12-17'}}});
 assert.equal(st(onDay),'進行中','JST の今日');
 const utcDay=await create({ステータス:{status:{name:'人対応'}},開始日:{date:{start:'2026-12-16'}}});
 assert.equal(st(utcDay),'人対応','JST では昨日');
 assert.equal(st(await patch(onDay.id,{開始日:{date:{start:'2026-12-18T00:00:00+09:00'}}})),'未着手','JST の翌日');
 // 境界の直前: 2026-12-16 14:59:59.999 UTC = 2026-12-16 23:59:59.999 JST
 Date.now=()=>Date.parse('2026-12-16T14:59:59.999Z');
 assert.equal(st(await create({ステータス:{status:{name:'Mac待ち'}},開始日:{date:{start:'2026-12-16'}}})),'Mac待ち');
 assert.equal(st(await create({ステータス:{status:{name:'Mac待ち'}},開始日:{date:{start:'2026-12-17'}}})),'未着手');
});
test('プロジェクトの ステータス には適用しない',async t=>{
 const {create}=await setup(t);
 const page=await create({ステータス:{status:{name:'進行中'}},開始日:{date:{start:FUTURE}}},'e'.repeat(32));
 assert.equal(st(page),'進行中');
 assert.equal(start(page).slice(0,10),FUTURE);
});
