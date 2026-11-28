import test from 'node:test';
import assert from 'node:assert/strict';
import { COMMANDS, completeBotCommands, SERVICE_HELP, createSessionPicker } from '../navigation.mjs';
const a={id:'11111111-1111-4111-8111-111111111111',name:'A'}, b={id:'22222222-2222-4222-8222-222222222222',name:'B'};
test('slash menu covers every supported native control and sessions without duplicates',()=>{
 const result=completeBotCommands([{command:'start',description:'old'},{command:'custom',description:'Extension'}]);
 assert.equal(new Set(result.map(x=>x.command)).size,result.length);
 for(const command of ['start','help','sessions','new','disconnect','status','model','thinking','settings','queue','name','compact','continue','next','abort','stop'])assert.ok(result.some(x=>x.command===command));
 assert.ok(result.some(x=>x.command==='custom'&&x.description==='Extension'));
});
test('host help supplements native discovery with selection examples',()=>{
 const text=SERVICE_HELP;
 assert.ok(text.includes('/sessions 1'));assert.ok(text.includes('/sessions <ID>'));assert.ok(text.includes('/sessions page 2'));
 assert.equal(COMMANDS.length,16);
 assert.ok(text.includes('/disconnect —'));
});
test('numbers start at one and map to the last confirmed list, not current sorting',()=>{
 const p=createSessionPicker();p.show([a,b]);assert.equal(p.resolve('1',[b,a]).info.id,a.id);assert.equal(p.resolve('2',[b,a]).info.id,b.id);
});
test('snapshot preview has no effect before confirmed list delivery',()=>{
 const p=createSessionPicker();p.show([a,b]);p.preview([b,a],{refresh:true});assert.equal(p.resolve('1',[b,a]).info.id,a.id);
});
test('new explicit listing can refresh numbering',()=>{
 const p=createSessionPicker();p.show([a,b]);p.show([b,a],{refresh:true});assert.equal(p.resolve('1',[a,b]).info.id,b.id);
});
test('pagination retains the same numbering across pages',()=>{
 const p=createSessionPicker();p.show([a,b]);assert.equal(p.preview([b,a])[0].id,a.id);p.show(p.preview([b,a]),{refresh:true});assert.equal(p.resolve('2',[b,a]).info.id,b.id);
});
test('removed session is not silently replaced by a different numbered session',()=>{
 const p=createSessionPicker();p.show([a,b]);assert.match(p.resolve('1',[b]).error,/no longer/);assert.equal(p.resolve('2',[b]).info.id,b.id);
});
test('full IDs and unique prefixes work without a prior numbered list',()=>{
 const p=createSessionPicker();assert.equal(p.resolve(a.id,[a,b]).info.id,a.id);assert.equal(p.resolve('22222222',[a,b]).info.id,b.id);
});
test('ambiguous prefix and out-of-range numbers are rejected',()=>{
 const p=createSessionPicker();p.show([a,b]);for(const n of ['0','3','99999999999999999999999'])assert.ok(p.resolve(n,[a,b]).error);
 assert.ok(p.resolve('11111111',[a,{...b,id:'11111111-2222-4222-8222-222222222222'}]).error);
});
test('bare choice is limited to the explicit selection interaction',()=>{
 const p=createSessionPicker();assert.equal(p.isBareChoice('1',[a,b]),false);p.show([a,b]);assert.equal(p.isBareChoice('1',[a,b]),true);assert.equal(p.isBareChoice(a.id,[a,b]),true);assert.equal(p.isBareChoice('22222222',[a,b]),true);assert.equal(p.isBareChoice('continue please',[a,b]),false);p.cancel();assert.equal(p.isBareChoice('1',[a,b]),false);
});
test('successful selection ends the bare-number interaction',()=>{
 const p=createSessionPicker();p.show([a,b]);p.resolve('1',[a,b]);assert.equal(p.isBareChoice('2',[a,b]),false);
});
test('expired number cannot remap against a new sort order',()=>{
 let now=100;const p=createSessionPicker({now:()=>now,ttl:10});p.show([a,b]);now=111;assert.ok(p.resolve('1',[b,a]).error);assert.equal(p.isBareChoice('1',[b,a]),false);assert.equal(p.resolve(b.id,[b,a]).info.id,b.id);
});
test('failed/unknown list delivery invalidates number choices',()=>{
 const p=createSessionPicker();p.show([a,b]);p.invalidate();assert.ok(p.resolve('1',[b,a]).error);assert.equal(p.active,false);
});
