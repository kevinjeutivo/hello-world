#!/usr/bin/env node
'use strict';
// tests/badge-day-label-561.test.js -- build 561.
//
// Bug fixed: pattern badges (Golden Cross, Death Cross, 52W High, 52W Low) counted age in
// trading bars and printed bar 0 as "today". Bar 0 is the latest SESSION, so early Monday
// morning (or any weekend/holiday) a Friday high read "52W High . today". Now bar 0 reads
// "today" only when its session is today's date on the user's own clock; otherwise it
// reads that session's weekday ("Fri"). Bars 1+ keep the trading-day form ("3d").
//
// Runs the ACTUAL shipped js/patterns.js (plus helpers/wheelbacktest/storage) in a vm.
// Bar timestamps are Yahoo-style 9:30am ET opens. All dates below are hand-checked:
//   Fri Nov 27 2026 (EST open 14:30 UTC), Thu Jul 2 2026 (EDT open 13:30 UTC; Fri Jul 3
//   2026 is the observed Independence Day holiday), Mon Jul 6 2026.
// The whole file is re-run in three device timezones to prove the weekday never shifts.
// Usage: node tests/badge-day-label-561.test.js

const fs=require('fs');
const path=require('path');
const vm=require('vm');
const assert=require('assert');
const cp=require('child_process');

if(!process.env.BADGE_TZ_CHILD){
  let bad=0;
  for(const tz of ['America/Los_Angeles','Pacific/Auckland','UTC']){
    const r=cp.spawnSync(process.execPath,[__filename],{env:Object.assign({},process.env,{BADGE_TZ_CHILD:'1',TZ:tz}),encoding:'utf8'});
    const last=(r.stdout||'').trim().split('\n').pop();
    console.log(`[device TZ ${tz}] ${last}`);
    if(r.status!==0){ bad++; console.log(r.stdout); console.log(r.stderr); }
  }
  console.log(bad?`\n${bad} timezone run(s) failed`:'\nall timezone runs passed');
  process.exit(bad?1:0);
}

const ROOT=path.join(__dirname,'..');
const src=p=>fs.readFileSync(path.join(ROOT,p),'utf8');
const utc=(y,mo,d,h,mi)=>Date.UTC(y,mo-1,d,h,mi);

function makeLocalStorage(){
  const store=new Map();
  return{getItem:k=>store.has(k)?store.get(k):null,setItem:(k,v)=>{store.set(k,String(v));},removeItem:k=>{store.delete(k);},clear:()=>store.clear()};
}
const ctx=vm.createContext({console,localStorage:makeLocalStorage(),window:{},toast:()=>{},setTimeout:()=>1,setInterval:()=>1,
  document:{getElementById:()=>null,querySelector:()=>null,querySelectorAll:()=>[],addEventListener(){},createElement:()=>({style:{}})},navigator:{onLine:true}});
for(const f of ['js/storage.js','js/helpers.js','js/wheelbacktest.js','js/patterns.js']) vm.runInContext(src(f),ctx,{filename:f});
// A controllable clock (both `new Date()` and Date.now()), and the display timezone the app uses.
vm.runInContext("var __now=0; (function(){const R=Date; Date=class extends R{constructor(...a){ if(a.length) super(...a); else super(__now); } static now(){ return __now; }};})();",ctx);
vm.runInContext("tzPref='PT';",ctx);
function setNow(ms){ ctx.__now=ms; }
function call(fn,...args){ ctx.__a=args; return vm.runInContext(`${fn}(...__a)`,ctx); }

let pass=0,fail=0;
function test(name,fn){
  try{ fn(); pass++; console.log('  ok  --',name); }
  catch(e){ fail++; console.log('FAIL  --',name); console.log('      '+(e&&e.stack?e.stack.split('\n').slice(0,3).join('\n      '):e)); }
}
function section(name){ console.log('\n== '+name+' =='); }

const FRI_TS=utc(2026,11,27,14,30)/1000;   // Fri Nov 27 2026 9:30am EST bar (epoch SECONDS, as stored)
const label=(d,ts,nowMs)=>{ setNow(nowMs); return call('_patDaysText',d,ts); };

// ============================================================================
section('_patDaysText: Friday-session bar read at different moments (display tz = PT)');
test('Mon Nov 30 12:59am PT (the screenshot): "Fri", not "today"',()=>{
  assert.strictEqual(label(0,FRI_TS,utc(2026,11,30,8,59)),'Fri');
});
test('Sat and Sun: still "Fri"',()=>{
  assert.strictEqual(label(0,FRI_TS,utc(2026,11,28,20,0)),'Fri');
  assert.strictEqual(label(0,FRI_TS,utc(2026,11,29,20,0)),'Fri');
});
test('Mon Nov 30 premarket (6:00am ET = 11:00 UTC): still "Fri"',()=>{
  assert.strictEqual(label(0,FRI_TS,utc(2026,11,30,11,0)),'Fri');
});
test('Fri Nov 27 10:00am PT (mid-session) and 12:59pm PT: "today"',()=>{
  assert.strictEqual(label(0,FRI_TS,utc(2026,11,27,18,0)),'today');
  assert.strictEqual(label(0,FRI_TS,utc(2026,11,27,20,59)),'today');
});
test('Fri 9:00pm PT is still Friday on the user\'s own clock: "today"; Sat 12:01am PT is "Fri"',()=>{
  assert.strictEqual(label(0,FRI_TS,utc(2026,11,28,5,0)),'today');   // 9:00pm PST Fri
  assert.strictEqual(label(0,FRI_TS,utc(2026,11,28,8,1)),'Fri');     // 12:01am PST Sat
});

section('_patDaysText: Thursday high, Friday a market holiday (Jul 2 / Jul 3 2026)');
const THU_TS=utc(2026,7,2,13,30)/1000;     // Thu Jul 2 2026 9:30am EDT
const MON_TS=utc(2026,7,6,13,30)/1000;     // Mon Jul 6 2026 9:30am EDT
test('during Thursday\'s session: "today"',()=>assert.strictEqual(label(0,THU_TS,utc(2026,7,2,17,0)),'today'));
test('Friday holiday (no bar exists), the weekend and Monday premarket: "Thu"',()=>{
  assert.strictEqual(label(0,THU_TS,utc(2026,7,3,17,0)),'Thu');
  assert.strictEqual(label(0,THU_TS,utc(2026,7,4,17,0)),'Thu');
  assert.strictEqual(label(0,THU_TS,utc(2026,7,6,11,0)),'Thu');
});
test('once Monday\'s bar exists the Thursday high is 1 TRADING day old: "1d" (holiday does not inflate it)',()=>{
  assert.strictEqual(label(1,THU_TS,utc(2026,7,6,17,0)),'1d');
  assert.strictEqual(label(0,MON_TS,utc(2026,7,6,17,0)),'today');
});

section('_patDaysText: unchanged forms and robustness');
test('bars 1+ are "Nd" regardless of the timestamp',()=>{
  assert.strictEqual(label(3,FRI_TS,utc(2026,11,30,8,59)),'3d');
  assert.strictEqual(label(16,null,utc(2026,11,30,8,59)),'16d');
});
test('epoch seconds, epoch milliseconds, Date and ISO string for the same bar give the same label',()=>{
  const now=utc(2026,11,30,8,59);
  assert.strictEqual(label(0,FRI_TS*1000,now),'Fri');
  assert.strictEqual(label(0,new Date(FRI_TS*1000),now),'Fri');
  assert.strictEqual(label(0,'2026-11-27T14:30:00Z',now),'Fri');
});
test('EDT and EST opens both land on their own session date',()=>{
  assert.strictEqual(label(0,utc(2026,10,30,13,30)/1000,utc(2026,11,2,12,0)),'Fri'); // Fri Oct 30 (EDT)
  assert.strictEqual(label(0,utc(2026,11,2,14,30)/1000,utc(2026,11,3,12,0)),'Mon');  // Mon Nov 2 (EST)
});
test('no usable timestamp at bar 0: "latest" (never a false "today")',()=>{
  const now=utc(2026,11,30,8,59);
  assert.strictEqual(label(0,null,now),'latest');
  assert.strictEqual(label(0,undefined,now),'latest');
  assert.strictEqual(label(0,'not a date',now),'latest');
});
test('display timezone UTC: Friday bar read Saturday 02:00 UTC is "Fri"; read Friday 20:00 UTC is "today"',()=>{
  vm.runInContext("tzPref='UTC';",ctx);
  try{
    assert.strictEqual(label(0,FRI_TS,utc(2026,11,28,2,0)),'Fri');
    assert.strictEqual(label(0,FRI_TS,utc(2026,11,27,20,0)),'today');
  }finally{ vm.runInContext("tzPref='PT';",ctx); }
});

// ============================================================================
section('Rendered badges (real engine + real renderers)');
// 300 rising closes ending on the Fri Nov 27 2026 bar: the last close is a new 52W high.
const closes=Array.from({length:300},(_,i)=>100+i);
const stamps=closes.map((_,i)=>FRI_TS-(closes.length-1-i)*86400);
ctx.__h={timestamps:stamps,closes}; vm.runInContext("S.set('hist2y_HIGH',__h)",ctx);
test('engine: the 52W High event is on the latest bar (daysAgo 0) and carries its timestamp',()=>{
  setNow(utc(2026,11,30,8,59));
  const p=call('_computePatternsForTicker','HIGH');
  const ev=p.events.find(e=>e.kind==='high52');
  assert.ok(ev&&ev.daysAgo===0&&ev.ts===FRI_TS);
});
test('Monday 12:59am PT: header pill and watchlist badge say "52W High . Fri"',()=>{
  setNow(utc(2026,11,30,8,59));
  const hd=call('_patternHeaderBadgeHtml','HIGH'), wl=call('_patternWatchlistBadgeHtml','HIGH');
  assert.ok(hd.includes('52W High &middot; Fri'),hd); assert.ok(!hd.includes('&middot; today'));
  assert.ok(wl.includes('52W High &middot; Fri'),wl); assert.ok(!wl.includes('&middot; today'));
});
test('Friday mid-session: both say "52W High . today"',()=>{
  setNow(utc(2026,11,27,18,0));
  assert.ok(call('_patternHeaderBadgeHtml','HIGH').includes('52W High &middot; today'));
  assert.ok(call('_patternWatchlistBadgeHtml','HIGH').includes('52W High &middot; today'));
});
test('tooltip still says "latest bar" with the real date',()=>{
  setNow(utc(2026,11,30,8,59));
  const hd=call('_patternHeaderBadgeHtml','HIGH');
  assert.ok(hd.includes('52W High -- latest bar (Nov 27, 2026)'),hd);
});

// ============================================================================
section('Source guards');
const PAT=src('js/patterns.js');
test('every _patDaysText call passes the event timestamp; the old unconditional "today" is gone',()=>{
  const calls=PAT.match(/_patDaysText\([^)]*\)/g)||[];
  assert.ok(calls.length>=3);
  for(const c of calls) if(!/function/.test(c)&&c!=='_patDaysText(d,ts)') assert.strictEqual(c,'_patDaysText(ev.daysAgo,ev.ts)',c);
  assert.ok(!/d===0\?'today':d\+'d'/.test(PAT));
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail?1:0);
