import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';
// 2026-12-25: 今日やる の並び (docs/rules.md §4)
const html=readFileSync(new URL('../src/app.html',import.meta.url),'utf8');
const ctx={};
runInNewContext(html.slice(html.indexOf('  // ---- 今日やる の並び ('),html.indexOf('  // ---- end 今日やる の並び ----'))+';this.todaySecs=todaySecs;',ctx);
const D='2026-12-25';
const T=(id,x={})=>({id,name:id,due:D,carry:0,parentIds:[],...x});
const run=(ts)=>Object.fromEntries(ctx.todaySecs(ts,D).map(([,c,l])=>[c||'main',[...l.map(t=>t.id)]]));

test('節の順: 持たせる物 → 今日の3つ → 今日 → 今夜 → 処理中 → あと → 先行待ち',()=>{
 assert.deepEqual([...ctx.todaySecs([],D).map(s=>s[1])],['carryh','mith','','eve','aih','later','blk']);
});
test('持たせる物は期限切れでも繰越でも畳まない',()=>{
 const s=run([T('a',{name:'水筒を持たせる',due:'2026-12-20',carry:3})]);
 assert.deepEqual(s.carryh,['a']);assert.deepEqual(s.later,[]);
});
test('今日の3つは期限切れ・繰越でも畳まない。4件以上は見出しで注意',()=>{
 const s=run([T('a',{mit:true,due:'2026-12-01',carry:5})]);
 assert.deepEqual(s.mith,['a']);
 assert.match(ctx.todaySecs([1,2,3,4].map(i=>T('m'+i,{mit:true})),D)[1][0],/4 件/);
});
test('期限切れ・繰越2回・親の繰越・丸つけ は「あとでいい物」',()=>{
 const s=run([T('od',{due:'2026-12-24'}),T('c1',{carry:1}),T('c2',{carry:2}),T('p',{carry:2}),T('k',{parentIds:['p']}),T('m',{name:'ドリルの丸つけ'}),T('ok'),T('nodue',{due:null})]);
 assert.deepEqual(s.later,['od','c2','p','k','m']);
 assert.deepEqual(s.main,['c1','ok','nodue']);
});
test('節の中は優先度順。無印は p2 と p3 の間、同じなら受け取った順',()=>{
 assert.deepEqual(run([T('x3',{priority:'p3'}),T('n1'),T('x1',{priority:'p1'}),T('n2'),T('x2',{priority:'p2'}),T('x4',{priority:'p4'})]).main,['x1','x2','n1','n2','x3','x4']);
});
test('どのタスクも 1 つの節にだけ入る。処理中・先行待ち・人対応・今夜',()=>{
 const ts=[T('ai',{aiActive:true,mit:true}),T('bl',{blocked:true,due:'2026-12-01'}),T('bm',{blocked:true,mit:true}),T('hu',{status:'人対応'}),T('ev',{evening:true})];
 const s=run(ts);
 assert.deepEqual(s.aih,['ai']);assert.deepEqual(s.blk,['bl']);assert.deepEqual(s.mith,['bm']);assert.deepEqual(s.main,['hu']);assert.deepEqual(s.eve,['ev']);
 assert.equal(Object.values(s).flat().length,ts.length);
});
