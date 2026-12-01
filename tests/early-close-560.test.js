#!/usr/bin/env node
'use strict';
// tests/early-close-560.test.js -- build 560.
//
// Bug fixed: shortened trading days (1:00pm ET close = 10:00am PT, e.g. the day
// after Thanksgiving) were only half-handled. getMarketState() and the banner
// countdown hardcoded a 4:00pm ET close, so the app said "MARKET OPEN" for three
// hours after the bell, and _isMarketActiveWindow() kept the 5-minute rule running
// until 5:00pm ET. The early-close rule itself was also wrong in places (it flagged
// Dec 31, and any Friday Jul 2 / Dec 23 / Dec 30, none of which NYSE closes early).
//
// Ground truth is NYSE's published calendar (nyse.com/trade/hours-calendars):
//   early closes at 1:00pm ET -- 2026: Nov 27, Dec 24 | 2027: Nov 26 | 2028: Jul 3, Nov 24.
// Runs the ACTUAL shipped helpers.js/ui.js code. All market dates are hand-checked UTC instants.
// Usage: node tests/early-close-560.test.js

const fs=require('fs');
const path=require('path');
const vm=require('vm');
const assert=require('assert');

const ROOT=path.join(__dirname,'..');
const src=p=>fs.readFileSync(path.join(ROOT,p),'utf8');
const utc=(y,mo,d,h,mi,s=0)=>Date.UTC(y,mo-1,d,h,mi,s);

function makeLocalStorage(){
  const store=new Map();
  return{getItem:k=>store.has(k)?store.get(k):null,setItem:(k,v)=>{store.set(k,String(v));},removeItem:k=>{store.delete(k);},clear:()=>store.clear()};
}
const banner={className:'',textContent:''};
const ctx=vm.createContext({console,localStorage:makeLocalStorage(),window:{scrollY:0,scrollTo(){},addEventListener(){}},toast:()=>{},
  setTimeout:()=>1,setInterval:()=>1,requestAnimationFrame:f=>f(),navigator:{onLine:true},
  document:{getElementById:id=>id==='market-status-banner'?banner:null,querySelector:()=>null,querySelectorAll:()=>[],addEventListener(){},createElement:()=>({style:{}})}});
for(const f of ['js/storage.js','js/helpers.js','js/ui.js']) vm.runInContext(src(f),ctx,{filename:f});
// A controllable clock: both `new Date()` and Date.now() read __now.
vm.runInContext("var __now=0; (function(){const R=Date; Date=class extends R{constructor(...a){ if(a.length) super(...a); else super(__now); } static now(){ return __now; }};})();",ctx);
const run=code=>vm.runInContext(code,ctx);
function call(fn,...args){ ctx.__a=args; return vm.runInContext(`${fn}(...__a)`,ctx); }
function setNow(ms){ ctx.__now=ms; }

let pass=0,fail=0;
function test(name,fn){
  try{ fn(); pass++; console.log('  ok  --',name); }
  catch(e){ fail++; console.log('FAIL  --',name); console.log('      '+(e&&e.stack?e.stack.split('\n').slice(0,3).join('\n      '):e)); }
}
function section(name){ console.log('\n== '+name+' =='); }

// 17:00 UTC is midday in New York on that date in any DST state.
const closeOf=(y,mo,d)=>call('_getSessionCloseMins',new Date(utc(y,mo,d,17,0)));
const isHol=(y,mo,d)=>call('isNYSEHoliday',new Date(utc(y,mo,d,17,0)));
const dowOf=(y,mo,d)=>new Date(utc(y,mo,d,17,0)).getUTCDay();

// ============================================================================
section('_getSessionCloseMins: NYSE published early closes (hand-checked weekdays)');
test('2026: Fri Nov 27 (day after Thanksgiving) and Thu Dec 24 close at 1:00pm ET',()=>{
  assert.strictEqual(dowOf(2026,11,27),5); assert.strictEqual(closeOf(2026,11,27),780);
  assert.strictEqual(dowOf(2026,12,24),4); assert.strictEqual(closeOf(2026,12,24),780);
});
test('2027: Fri Nov 26 closes early',()=>{ assert.strictEqual(dowOf(2027,11,26),5); assert.strictEqual(closeOf(2027,11,26),780); });
test('2028: Mon Jul 3 and Fri Nov 24 close early',()=>{
  assert.strictEqual(dowOf(2028,7,3),1);   assert.strictEqual(closeOf(2028,7,3),780);
  assert.strictEqual(dowOf(2028,11,24),5); assert.strictEqual(closeOf(2028,11,24),780);
});
test('earlier years: Thu Jul 3 2025, Wed Dec 24 2025, Tue Dec 24 2024, Mon Dec 24 2029',()=>{
  assert.strictEqual(dowOf(2025,7,3),4);   assert.strictEqual(closeOf(2025,7,3),780);
  assert.strictEqual(dowOf(2025,12,24),3); assert.strictEqual(closeOf(2025,12,24),780);
  assert.strictEqual(dowOf(2024,12,24),2); assert.strictEqual(closeOf(2024,12,24),780);
  assert.strictEqual(dowOf(2029,12,24),1); assert.strictEqual(closeOf(2029,12,24),780);
});

section('_getSessionCloseMins: days the OLD rule wrongly shortened are full days');
test('Dec 31 is a normal 4:00pm day (NYSE has no New Year\'s Eve early close)',()=>{
  assert.strictEqual(closeOf(2026,12,31),960); assert.strictEqual(closeOf(2025,12,31),960); assert.strictEqual(closeOf(2028,12,29),960);
});
test('Fri Jul 2 2027 (Jul 4 is a Sunday, holiday observed Mon Jul 5) is a full day',()=>{
  assert.strictEqual(dowOf(2027,7,2),5); assert.strictEqual(closeOf(2027,7,2),960);
  assert.strictEqual(isHol(2027,7,5),true);
});
test('Fri Dec 23 2022 and Fri Dec 30 2022 are full days',()=>{
  assert.strictEqual(dowOf(2022,12,23),5); assert.strictEqual(closeOf(2022,12,23),960);
  assert.strictEqual(dowOf(2022,12,30),5); assert.strictEqual(closeOf(2022,12,30),960);
});
test('Thu Jul 2 2026 is a full day; Fri Jul 3 2026 is the observed holiday, not an early close',()=>{
  assert.strictEqual(closeOf(2026,7,2),960); assert.strictEqual(isHol(2026,7,3),true);
});
test('Fri Dec 24 2027 is the observed Christmas holiday (not an early close)',()=>{
  assert.strictEqual(dowOf(2027,12,24),5); assert.strictEqual(isHol(2027,12,24),true);
});
test('ordinary days: Mon Nov 30 2026, Wed Nov 25 2026 (day before Thanksgiving)',()=>{
  assert.strictEqual(closeOf(2026,11,30),960); assert.strictEqual(closeOf(2026,11,25),960);
});

section('Whole-calendar check against the published list (2026-2028)');
test('exactly the published early-close days are open weekdays with a 1:00pm close',()=>{
  const found=[];
  for(const y of [2026,2027,2028]){
    for(let t=utc(y,1,1,17,0);t<utc(y+1,1,1,17,0);t+=86400000){
      const d=new Date(t); const dow=d.getUTCDay();
      if(dow===0||dow===6||call('isNYSEHoliday',d))continue;
      if(call('_getSessionCloseMins',d)===780)found.push(d.toISOString().slice(0,10));
    }
  }
  assert.deepStrictEqual(found,['2026-11-27','2026-12-24','2027-11-26','2028-07-03','2028-11-24']);
});

// ============================================================================
section('getMarketState: Fri Nov 27 2026 (early close, EST: 1:00pm ET = 18:00 UTC)');
const state=ms=>{ setNow(ms); const s=run('getMarketState()'); return s.state+(s.reason?'/'+s.reason:''); };
test('9:29 premarket, 9:30 open, 12:59 open',()=>{
  assert.strictEqual(state(utc(2026,11,27,14,29)),'premarket');
  assert.strictEqual(state(utc(2026,11,27,14,30)),'open');
  assert.strictEqual(state(utc(2026,11,27,17,59)),'open');
});
test('1:00pm ET is after-hours (not open), and stays so through 7:59pm; 8:00pm is closed',()=>{
  assert.strictEqual(state(utc(2026,11,27,18,0)),'afterhours');
  assert.strictEqual(state(utc(2026,11,27,20,59)),'afterhours'); // 3:59pm -- used to say "open"
  assert.strictEqual(state(utc(2026,11,27,21,0)),'afterhours');  // 4:00pm
  assert.strictEqual(state(utc(2026,11,28,0,59)),'afterhours');  // 7:59pm
  assert.strictEqual(state(utc(2026,11,28,1,0)),'closed/overnight'); // 8:00pm
});
section('getMarketState: normal day and holidays unchanged');
test('Mon Nov 30 2026: 3:59pm open, 4:00pm after-hours',()=>{
  assert.strictEqual(state(utc(2026,11,30,20,59)),'open');
  assert.strictEqual(state(utc(2026,11,30,21,0)),'afterhours');
});
test('Thanksgiving Thu Nov 26 and Fri Jul 3 2026 are closed (holiday); Sat is closed (weekend)',()=>{
  assert.strictEqual(state(utc(2026,11,26,15,0)),'closed/holiday');
  assert.strictEqual(state(utc(2026,7,3,15,0)),'closed/holiday');
  assert.strictEqual(state(utc(2026,11,28,15,0)),'closed/weekend');
});
test('EDT early close, Mon Jul 3 2028: 12:59pm ET (16:59 UTC) open, 1:00pm ET (17:00 UTC) after-hours',()=>{
  assert.strictEqual(state(utc(2028,7,3,16,59)),'open');
  assert.strictEqual(state(utc(2028,7,3,17,0)),'afterhours');
});
test('Thu Dec 24 2026: 1:00pm ET (18:00 UTC) is after-hours',()=>{
  assert.strictEqual(state(utc(2026,12,24,17,59)),'open');
  assert.strictEqual(state(utc(2026,12,24,18,0)),'afterhours');
});

// ============================================================================
section('_isMarketActiveWindow: one hour past the real close');
const win=ms=>call('_isMarketActiveWindow',ms);
test('early-close day: 9:29 off, 9:30 on, 1:59pm ET on, 2:00pm ET off',()=>{
  assert.strictEqual(win(utc(2026,11,27,14,29)),false); assert.strictEqual(win(utc(2026,11,27,14,30)),true);
  assert.strictEqual(win(utc(2026,11,27,18,59)),true);  assert.strictEqual(win(utc(2026,11,27,19,0)),false);
});
test('normal day unchanged: 4:59pm ET on, 5:00pm ET off',()=>{
  assert.strictEqual(win(utc(2026,11,30,21,59)),true); assert.strictEqual(win(utc(2026,11,30,22,0)),false);
});
test('weekend still off; Christmas Eve 2026 off from 2:00pm ET',()=>{
  assert.strictEqual(win(utc(2026,11,28,15,0)),false);
  assert.strictEqual(win(utc(2026,12,24,18,59)),true); assert.strictEqual(win(utc(2026,12,24,19,0)),false);
});
test('consistent with the cache settle rule: at 3pm ET on Nov 27 a 1:30pm snapshot is stale, a 2:10pm one is fresh',()=>{
  const now=utc(2026,11,27,20,0);
  assert.strictEqual(call('_isPriceCacheFresh',utc(2026,11,27,18,30),now),false);
  assert.strictEqual(call('_isPriceCacheFresh',utc(2026,11,27,19,10),now),true);
});

// ============================================================================
section('Banner countdown uses the real close (shown in Pacific time)');
const bannerAt=ms=>{ setNow(ms); run('updateMarketBanner()'); return banner.textContent; };
test('early-close day, 9:00am PT (12:00 ET): closes in 1h 0m at 10:00 AM PT',()=>{
  assert.strictEqual(bannerAt(utc(2026,11,27,17,0)),'MARKET OPEN -- closes in 1h 0m (at 10:00 AM PT)');
  assert.strictEqual(banner.className,'mkt-open');
});
test('early-close day, 9:55am PT: final-10-minutes seconds countdown to 10:00 AM PT',()=>{
  assert.strictEqual(bannerAt(utc(2026,11,27,17,55)),'MARKET OPEN -- closes in 5:00 (at 10:00 AM PT)');
});
test('early-close day, 10:00am PT: no longer "open"',()=>{
  const t=bannerAt(utc(2026,11,27,18,0));
  assert.ok(!/MARKET OPEN/.test(t),t); assert.strictEqual(banner.className,'mkt-prepost');
});
test('normal day unchanged: Mon Nov 30 at 9:00am PT closes in 4h 0m at 1:00 PM PT',()=>{
  assert.strictEqual(bannerAt(utc(2026,11,30,17,0)),'MARKET OPEN -- closes in 4h 0m (at 1:00 PM PT)');
});

// ============================================================================
section('Source guards');
const UI=src('js/ui.js'), HELPERS=src('js/helpers.js');
test('getMarketState and the banner derive the close from _getSessionCloseMins, not a literal 960',()=>{
  assert.ok(!/minsLeft\s*=\s*960\s*-/.test(UI),'banner countdown must not hardcode 960');
  assert.ok(!/totalMins<960/.test(UI)&&!/totalMins>=960/.test(UI),'getMarketState must not hardcode 960');
});
test('_isMarketActiveWindow derives its end from _getSessionCloseMins, not 17*60',()=>{
  assert.ok(!/closeBufferMins\s*=\s*17\s*\*\s*60/.test(HELPERS));
  assert.ok(/closeBufferMins=\(typeof _getSessionCloseMins/.test(HELPERS));
});
test('the old wrong rules cannot come back (Dec 31, Fri Jul 2 / Dec 23 / Dec 30)',()=>{
  assert.ok(!/mo===12&&dy===31/.test(UI)); assert.ok(!/dy===30&&dow===/.test(UI));
  assert.ok(!/mo===7&&dy===2/.test(UI));    assert.ok(!/dy===23&&dow===/.test(UI));
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail?1:0);
