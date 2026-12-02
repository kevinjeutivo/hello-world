#!/usr/bin/env node
'use strict';
// tests/earnings-override-562.test.js -- build 562.
//
// Feature: a manual correction for the UPCOMING earnings date, plus a flag-only
// gap hint. Two real cases drove it (both hand-built below as ground truth):
//   CRWD: the provider kept showing a Dec 1 2026 report after CrowdStrike had already
//         reported on Nov 23 and cancelled the Dec 1 call.
//   GLW:  the provider skipped Corning's Q4 slot (late Jan 2027) and showed Apr 26 2027,
//         181 days after the Oct 27 2026 report.
//
// Runs the ACTUAL shipped js/helpers.js (whole file) and extracts the real
// _earningsStripHtml from js/ticker.js. Clock: today (ET) is Tue Dec 1 2026 unless stated.
// Usage: node tests/earnings-override-562.test.js

const fs=require('fs');
const path=require('path');
const vm=require('vm');
const assert=require('assert');

const ROOT=path.join(__dirname,'..');
const src=p=>fs.readFileSync(path.join(ROOT,p),'utf8');
const utc=(y,mo,d,h=17,mi=0)=>Date.UTC(y,mo-1,d,h,mi); // 17:00 UTC is midday in New York

function makeLocalStorage(){
  const store=new Map();
  return{getItem:k=>store.has(k)?store.get(k):null,setItem:(k,v)=>{store.set(k,String(v));},removeItem:k=>{store.delete(k);},clear:()=>store.clear(),
    get length(){return store.size;},key:i=>Array.from(store.keys())[i]};
}
const ctx=vm.createContext({console,localStorage:makeLocalStorage(),window:{},toast:()=>{},setTimeout:()=>1,setInterval:()=>1,
  document:{getElementById:()=>null,querySelector:()=>null,querySelectorAll:()=>[],addEventListener(){},createElement:()=>({style:{}})},navigator:{onLine:true}});
for(const f of ['js/storage.js','js/helpers.js']) vm.runInContext(src(f),ctx,{filename:f});
vm.runInContext("var __now=0; (function(){const R=Date; Date=class extends R{constructor(...a){ if(a.length) super(...a); else super(__now); } static now(){ return __now; }};})();",ctx);
vm.runInContext("tzPref='PT';",ctx);
// Extract the real strip renderer from ticker.js (the whole file needs a full DOM).
{
  const t=src('js/ticker.js'); const start=t.indexOf('function _earningsStripHtml(');
  assert(start>=0,'_earningsStripHtml not found');
  let i=t.indexOf('{',start),depth=0,end;
  for(;i<t.length;i++){ if(t[i]==='{')depth++; else if(t[i]==='}'&&!--depth){end=i+1;break;} }
  vm.runInContext(t.slice(start,end),ctx);
}
const setNow=ms=>{ctx.__now=ms;};
// Results are copied out of the vm as plain JSON so deepStrictEqual compares values, not
// the vm realm's Object prototypes.
const plain=v=>(v===undefined?undefined:JSON.parse(JSON.stringify(v)));
const call=(fn,...a)=>{ctx.__a=a;return plain(vm.runInContext(`${fn}(...__a)`,ctx));};
const S_get=k=>call('S.get',k), S_set=(k,v)=>{ctx.__k=k;ctx.__v=v;vm.runInContext('S.set(__k,__v)',ctx);};
const reset=()=>{ctx.localStorage.clear();setNow(utc(2026,12,1));};

let pass=0,fail=0;
function test(name,fn){
  try{ reset(); fn(); pass++; console.log('  ok  --',name); }
  catch(e){ fail++; console.log('FAIL  --',name); console.log('      '+(e&&e.stack?e.stack.split('\n').slice(0,3).join('\n      '):e)); }
}
function section(name){ console.log('\n== '+name+' =='); }

const row=(date,hour)=>({date,hour:hour||null});
const resolve=(t,rows)=>call('_resolveUpcomingEarnings',t,rows);
function seed(t,ov){S_set('earnings_override_'+t,ov);}
const dateOv=(over)=>Object.assign({mode:'date',date:'2027-01-28',hour:'amc',providerDate:'2027-04-26',providerHour:null,seenProviderDate:'2027-04-26',seenProviderHour:null,dismissedProviderDate:null,setTs:'12/01/2026, 09:00 PT'},over||{});
const noneOv=(over)=>Object.assign({mode:'none',date:null,hour:null,providerDate:'2026-12-01',providerHour:'amc',seenProviderDate:'2026-12-01',seenProviderHour:'amc',dismissedProviderDate:null,setTs:'12/01/2026, 09:00 PT'},over||{});

// ============================================================================
section('Resolver: no override behaves exactly as before');
test('earliest row dated today or later wins; past rows are ignored',()=>{
  const r=resolve('CRWD',[row('2026-11-23','amc'),row('2027-03-02','amc'),row('2026-12-01','amc')]);
  assert.strictEqual(r.date,'2026-12-01'); assert.strictEqual(r.hour,'amc'); assert.strictEqual(r.source,'provider');
});
test('a failed (undefined) or empty calendar gives no date',()=>{
  assert.strictEqual(resolve('CRWD',undefined).date,null); assert.strictEqual(resolve('CRWD',[]).date,null);
});

section('Resolver: manual date (Corning: provider skipped Q4)');
test('manual Jan 28 beats the provider\'s Apr 26; provider date is reported alongside',()=>{
  seed('GLW',dateOv());
  const r=resolve('GLW',[row('2027-04-26')]);
  assert.strictEqual(r.date,'2027-01-28'); assert.strictEqual(r.hour,'amc'); assert.strictEqual(r.source,'manual');
  assert.strictEqual(r.manualKind,'date'); assert.strictEqual(r.providerDate,'2027-04-26'); assert.strictEqual(r.providerChange,null);
});
test('provider catches up to the same date: the override drops itself',()=>{
  seed('GLW',dateOv());
  const r=resolve('GLW',[row('2027-01-28','amc')]);
  assert.strictEqual(r.source,'provider'); assert.strictEqual(r.date,'2027-01-28');
  assert.strictEqual(S_get('earnings_override_GLW'),null);
});
test('provider later shows a DIFFERENT date: manual still wins, a prompt is surfaced',()=>{
  seed('GLW',dateOv());
  const r=resolve('GLW',[row('2027-01-30','amc')]);
  assert.strictEqual(r.date,'2027-01-28'); assert.strictEqual(r.source,'manual');
  assert.deepStrictEqual(r.providerChange,{date:'2027-01-30',hour:'amc'});
});
test('"Keep mine" silences that provider date, but a further change prompts again',()=>{
  seed('GLW',dateOv());
  resolve('GLW',[row('2027-01-30')]);                         // records seenProviderDate
  assert.strictEqual(call('keepEarningsOverride','GLW'),true);
  assert.strictEqual(resolve('GLW',[row('2027-01-30')]).providerChange,null);
  assert.deepStrictEqual(resolve('GLW',[row('2027-02-02')]).providerChange,{date:'2027-02-02',hour:null});
});
test('provider unchanged since save: no prompt',()=>{
  seed('GLW',dateOv());
  assert.strictEqual(resolve('GLW',[row('2027-04-26')]).providerChange,null);
});
test('provider had no date at save time and later lists one: prompts',()=>{
  seed('GLW',dateOv({providerDate:null,seenProviderDate:null}));
  assert.deepStrictEqual(resolve('GLW',[row('2027-04-26')]).providerChange,{date:'2027-04-26',hour:null});
});
test('expiry boundary: active ON the manual date, expired the day after (and the key is removed)',()=>{
  seed('GLW',dateOv({date:'2026-12-01'}));
  setNow(utc(2026,12,1)); assert.strictEqual(resolve('GLW',[row('2027-04-26')]).source,'manual');
  setNow(utc(2026,12,2)); const r=resolve('GLW',[row('2027-04-26')]);
  assert.strictEqual(r.source,'provider'); assert.strictEqual(r.date,'2027-04-26');
  assert.strictEqual(S_get('earnings_override_GLW'),null);
});
test('failed fetch (undefined) keeps the override and uses it; provider seen-date is not overwritten',()=>{
  seed('GLW',dateOv());
  const r=resolve('GLW',undefined);
  assert.strictEqual(r.date,'2027-01-28'); assert.strictEqual(r.source,'manual');
  assert.strictEqual(S_get('earnings_override_GLW').seenProviderDate,'2027-04-26');
});
test('successful fetch with no future rows: override still applies and the provider\'s absence is recorded',()=>{
  seed('GLW',dateOv());
  const r=resolve('GLW',[]);
  assert.strictEqual(r.date,'2027-01-28'); assert.strictEqual(S_get('earnings_override_GLW').seenProviderDate,null);
});

section('Resolver: "already reported" (CrowdStrike: stale Dec 1)');
test('hides exactly the marked provider date',()=>{
  seed('CRWD',noneOv());
  const r=resolve('CRWD',[row('2026-12-01','amc')]);
  assert.strictEqual(r.date,null); assert.strictEqual(r.hour,null); assert.strictEqual(r.source,'manual');
  assert.strictEqual(r.manualKind,'none'); assert.strictEqual(r.providerDate,'2026-12-01');
});
test('provider moves on to a different date: nothing is hidden; the old date stays suppressed',()=>{
  seed('CRWD',noneOv());
  const r=resolve('CRWD',[row('2027-03-03','amc')]);
  assert.strictEqual(r.date,'2027-03-03'); assert.strictEqual(r.source,'provider');
  assert.strictEqual(call('_earningsDateSuppressed','CRWD','2026-12-01'),true);
  assert.strictEqual(call('_earningsDateSuppressed','CRWD','2027-03-03'),false);
});
test('provider drops the row entirely: still shows "none upcoming" until the date passes',()=>{
  seed('CRWD',noneOv());
  assert.strictEqual(resolve('CRWD',[]).manualKind,'none');
});
test('failed fetch keeps the suppression',()=>{
  seed('CRWD',noneOv());
  const r=resolve('CRWD',undefined);
  assert.strictEqual(r.date,null); assert.strictEqual(r.manualKind,'none');
});
test('after the date passes: inert (provider shown) but the tombstone persists; evicted after retention',()=>{
  seed('CRWD',noneOv());
  setNow(utc(2026,12,2));
  const r=resolve('CRWD',[row('2027-03-03')]);
  assert.strictEqual(r.source,'provider');
  assert.strictEqual(call('_earningsDateSuppressed','CRWD','2026-12-01'),true);
  setNow(utc(2026,12,1)+(740+10)*86400000);   // exactly _EARN_EVICT_DAYS + 10: still kept
  resolve('CRWD',[]); assert.notStrictEqual(S_get('earnings_override_CRWD'),null);
  setNow(utc(2026,12,1)+(740+11)*86400000);   // one day past: evicted
  resolve('CRWD',[]); assert.strictEqual(S_get('earnings_override_CRWD'),null);
});

// ============================================================================
section('setEarningsOverride / clearEarningsOverride: validation and cache effects');
test('rejects: bad date, past date, the provider\'s own date, hiding when there is no provider date',()=>{
  S_set('snap_GLW',{ticker:'GLW',earningsDate:'2027-04-26',earningsHour:null,earningsSource:'provider'});
  assert.strictEqual(call('setEarningsOverride','GLW',{mode:'date',date:'2027-02-30'}).ok,false);
  assert.strictEqual(call('setEarningsOverride','GLW',{mode:'date',date:'not a date'}).ok,false);
  assert.strictEqual(call('setEarningsOverride','GLW',{mode:'date',date:'2026-11-30'}).ok,false);
  assert.strictEqual(call('setEarningsOverride','GLW',{mode:'date',date:'2027-04-26'}).ok,false);
  S_set('snap_VTI',{ticker:'VTI',earningsDate:null,earningsSource:'provider'});
  assert.strictEqual(call('setEarningsOverride','VTI',{mode:'none'}).ok,false);
  assert.strictEqual(call('setEarningsOverride','GLW',{mode:'bogus'}).ok,false);
  assert.strictEqual(S_get('earnings_override_GLW'),null);
});
test('today is a valid manual date',()=>{
  S_set('snap_GLW',{ticker:'GLW',earningsDate:'2027-04-26',earningsSource:'provider'});
  assert.strictEqual(call('setEarningsOverride','GLW',{mode:'date',date:'2026-12-01'}).ok,true);
});
test('Corning: manual Jan 28 AMC patches the snap and the Earnings tab cache, and is recorded as pending',()=>{
  S_set('snap_GLW',{ticker:'GLW',price:118.17,earningsDate:'2027-04-26',earningsHour:null,earningsSource:'provider'});
  S_set('earnings_data',{data:[{ticker:'GLW',earningsDate:'2027-04-26',earningsHour:null},{ticker:'AAPL',earningsDate:'2027-01-29'}],ts:'x',tsEpoch:1});
  S_set('earnings_pending_GLW',[{date:'2027-04-26',hour:null,savedTs:'x'}]);
  const r=call('setEarningsOverride','GLW',{mode:'date',date:'2027-01-28',hour:'amc'});
  assert.strictEqual(r.ok,true);
  const snap=S_get('snap_GLW');
  assert.strictEqual(snap.earningsDate,'2027-01-28'); assert.strictEqual(snap.earningsHour,'amc');
  assert.strictEqual(snap.earningsSource,'manual'); assert.strictEqual(snap.earningsManualKind,'date');
  assert.strictEqual(snap.earningsProviderDate,'2027-04-26'); assert.strictEqual(snap.price,118.17); // rest of the snap untouched
  const cache=S_get('earnings_data').data;
  assert.strictEqual(cache.find(e=>e.ticker==='GLW').earningsDate,'2027-01-28');
  assert.strictEqual(cache.find(e=>e.ticker==='AAPL').earningsDate,'2027-01-29');   // other tickers untouched
  const pend=S_get('earnings_pending_GLW');
  assert.ok(pend.some(p=>p.date==='2027-01-28'&&p.hour==='amc'),JSON.stringify(pend));
});
test('editing a manual date replaces the old pending entry; Reset restores the provider date and removes the manual pending entry',()=>{
  S_set('snap_GLW',{ticker:'GLW',earningsDate:'2027-04-26',earningsSource:'provider'});
  call('setEarningsOverride','GLW',{mode:'date',date:'2027-01-28',hour:'amc'});
  call('setEarningsOverride','GLW',{mode:'date',date:'2027-01-29',hour:'bmo'});
  let pend=S_get('earnings_pending_GLW');
  assert.ok(!pend.some(p=>p.date==='2027-01-28')); assert.ok(pend.some(p=>p.date==='2027-01-29'&&p.hour==='bmo'));
  // after the first save the snap's own date is manual: provider context must come from earningsProvider*, not earningsDate
  assert.strictEqual(S_get('earnings_override_GLW').providerDate,'2027-04-26');
  assert.strictEqual(call('clearEarningsOverride','GLW'),true);
  const snap=S_get('snap_GLW');
  assert.strictEqual(snap.earningsDate,'2027-04-26'); assert.strictEqual(snap.earningsSource,'provider');
  assert.strictEqual(S_get('earnings_override_GLW'),null);
  pend=S_get('earnings_pending_GLW')||[]; assert.ok(!pend.some(p=>p.date==='2027-01-29'));
  assert.strictEqual(call('clearEarningsOverride','GLW'),false); // nothing left to clear
});
test('CrowdStrike: marking Dec 1 as already reported clears it from the snap, the tab cache and pending',()=>{
  S_set('snap_CRWD',{ticker:'CRWD',earningsDate:'2026-12-01',earningsHour:'amc',earningsSource:'provider'});
  S_set('earnings_data',{data:[{ticker:'CRWD',earningsDate:'2026-12-01'},{ticker:'AAPL',earningsDate:'2027-01-29'}],ts:'x',tsEpoch:1});
  S_set('earnings_pending_CRWD',[{date:'2026-12-01',hour:'amc',savedTs:'x'}]);
  assert.strictEqual(call('setEarningsOverride','CRWD',{mode:'none'}).ok,true);
  const snap=S_get('snap_CRWD');
  assert.strictEqual(snap.earningsDate,null); assert.strictEqual(snap.earningsManualKind,'none'); assert.strictEqual(snap.earningsProviderDate,'2026-12-01');
  assert.deepStrictEqual(S_get('earnings_data').data.map(e=>e.ticker),['AAPL']);
  assert.deepStrictEqual(S_get('earnings_pending_CRWD'),[]);
});
test('Reset after "none" brings the provider date back',()=>{
  S_set('snap_CRWD',{ticker:'CRWD',earningsDate:'2026-12-01',earningsHour:'amc',earningsSource:'provider'});
  call('setEarningsOverride','CRWD',{mode:'none'});
  call('clearEarningsOverride','CRWD');
  const snap=S_get('snap_CRWD');
  assert.strictEqual(snap.earningsDate,'2026-12-01'); assert.strictEqual(snap.earningsHour,'amc'); assert.strictEqual(snap.earningsSource,'provider');
});

section('A date marked "not happening" can never be saved or confirmed');
test('saveEarningsPending skips a suppressed date',()=>{
  seed('CRWD',noneOv());
  call('saveEarningsPending','CRWD','2026-12-01','amc');
  assert.strictEqual(S_get('earnings_pending_CRWD'),null);
  call('saveEarningsPending','CRWD','2027-03-03','amc');
  assert.strictEqual(S_get('earnings_pending_CRWD').length,1);
});
test('even with Yahoo evidence, a suppressed date is neither verified nor promoted nor mined from the calendar',()=>{
  S_set('snap_CRWD',{ticker:'CRWD',earningsDate:null,earningsHistoryYahoo:[{date:'2026-10-31',epsActual:1.1}]});
  S_set('earnings_pending_CRWD',[{date:'2026-12-01',hour:'amc',savedTs:'x'}]);
  seed('CRWD',noneOv());
  setNow(utc(2026,12,3));
  assert.strictEqual(call('_hasEarningsActualEvidence','CRWD','2026-12-01'),false);
  assert.strictEqual(call('_isVerifiedEarningsDate','CRWD','2026-12-01'),false);
  call('promoteEarningsPending','CRWD');
  call('_supplementConfirmedEarnings','CRWD',[row('2026-12-01','amc')]);
  assert.ok(!(S_get('earnings_confirmed_CRWD')||[]).some(c=>c.date==='2026-12-01'));
});

section('CrowdStrike end to end: the real Nov 23 report is no longer shadowed by the stale Dec 1');
const CRWD_ROWS=[row('2026-11-23','amc'),row('2026-12-01','amc')];
const crwdSnap=()=>({ticker:'CRWD',earningsDate:'2026-12-01',earningsHour:'amc',earningsSource:'provider',earningsHistoryYahoo:[{date:'2026-10-31',epsActual:1.1}]});
test('BEFORE the correction: the stale upcoming date makes Nov 23 look like a superseded estimate (the reported problem)',()=>{
  S_set('snap_CRWD',crwdSnap());
  assert.strictEqual(call('_earningsConflictsWithUpcoming','CRWD','2026-11-23'),true);
  call('_supplementConfirmedEarnings','CRWD',CRWD_ROWS);
  assert.ok(!(S_get('earnings_confirmed_CRWD')||[]).some(c=>c.date==='2026-11-23'));
});
test('AFTER marking Dec 1 as already reported: Nov 23 is confirmed, Dec 1 is not',()=>{
  S_set('snap_CRWD',crwdSnap());
  assert.strictEqual(call('setEarningsOverride','CRWD',{mode:'none'}).ok,true);
  assert.strictEqual(call('_earningsConflictsWithUpcoming','CRWD','2026-11-23'),false);
  call('_supplementConfirmedEarnings','CRWD',CRWD_ROWS);
  const conf=(S_get('earnings_confirmed_CRWD')||[]).map(c=>c.date);
  assert.deepStrictEqual(conf,['2026-11-23']);
});

// ============================================================================
section('Gap hint (Corning: Oct 27 2026 report, provider says Apr 26 2027)');
const corning=()=>{S_set('earnings_confirmed_GLW',[{date:'2026-10-27',hour:'bmo'}]);};
const dayDiff=(a,b)=>Math.round((Date.parse(b+'T12:00:00Z')-Date.parse(a+'T12:00:00Z'))/86400000);
test('Apr 26 2027 is 181 days after Oct 27 2026 and is flagged',()=>{
  corning();
  assert.strictEqual(dayDiff('2026-10-27','2027-04-26'),181);
  const h=call('_earningsGapHint','GLW','2027-04-26');
  assert.strictEqual(h.days,181); assert.strictEqual(h.lastDate,'2026-10-27'); assert.strictEqual(h.text,'181 days after the last report (usually about 90)');
});
test('expected Jan 28 2027 (93 days) is not flagged',()=>{
  corning(); assert.strictEqual(dayDiff('2026-10-27','2027-01-28'),93);
  assert.strictEqual(call('_earningsGapHint','GLW','2027-01-28'),null);
});
test('threshold: exactly 130 days is not flagged, 131 is',()=>{
  corning();
  assert.strictEqual(dayDiff('2026-10-27','2027-03-06'),130); assert.strictEqual(call('_earningsGapHint','GLW','2027-03-06'),null);
  assert.strictEqual(dayDiff('2026-10-27','2027-03-07'),131); assert.strictEqual(call('_earningsGapHint','GLW','2027-03-07').days,131);
});
test('no hint without a known last report, without a date, or when the last report is not before the date',()=>{
  assert.strictEqual(call('_earningsGapHint','GLW','2027-04-26'),null);
  corning();
  assert.strictEqual(call('_earningsGapHint','GLW',null),null);
  assert.strictEqual(call('_earningsGapHint','GLW','2026-10-27'),null);
});
test('a future confirmed date is not a "last report"; the most recent past one is used',()=>{
  S_set('earnings_confirmed_GLW',[{date:'2026-07-28'},{date:'2026-10-27'},{date:'2027-01-28'}]);
  assert.strictEqual(call('_lastEarningsReportDate','GLW'),'2026-10-27');
});
test('earnings_hist_ entries count only if the existing trust filter accepts them',()=>{
  S_set('snap_GLW',{ticker:'GLW',earningsHistoryYahoo:[{date:'2026-09-30',epsActual:0.91}]});
  S_set('earnings_hist_GLW',{data:[{date:'2026-10-27',source:'auto'}]});
  assert.strictEqual(call('_lastEarningsReportDate','GLW'),'2026-10-27'); // verified: Sep 30 actual is 27 days before
  S_set('snap_GLW',{ticker:'GLW',earningsHistoryYahoo:[]});
  assert.strictEqual(call('_lastEarningsReportDate','GLW'),null);          // recent and unverified: not trusted
});

// ============================================================================
section('Validator (backup import) and storage');
test('_normalizeEarningsOverride keeps a valid date override and a valid none override, and survives a JSON round trip',()=>{
  const a=dateOv(), b=noneOv();
  assert.deepStrictEqual(call('_normalizeEarningsOverride',JSON.parse(JSON.stringify(a))),a);
  assert.deepStrictEqual(call('_normalizeEarningsOverride',JSON.parse(JSON.stringify(b))),b);
});
test('rejects malformed values',()=>{
  const n=v=>call('_normalizeEarningsOverride',v);
  assert.strictEqual(n(null),null); assert.strictEqual(n('x'),null); assert.strictEqual(n([]),null);
  assert.strictEqual(n({mode:'bogus',date:'2027-01-28'}),null);
  assert.strictEqual(n({mode:'date'}),null);                          // date mode needs a date
  assert.strictEqual(n({mode:'date',date:'2027-02-30'}),null);        // impossible date
  assert.strictEqual(n({mode:'none'}),null);                          // none mode needs the provider date it hides
  assert.strictEqual(n({mode:'none',providerDate:'12/01/2026'}),null);
});
test('sanitizes fields: bad hour becomes null, junk keys dropped, none mode carries no manual date',()=>{
  const o=call('_normalizeEarningsOverride',{mode:'date',date:'2027-01-28',hour:'lunch',evil:'<script>',providerDate:'garbage'});
  assert.strictEqual(o.hour,null); assert.strictEqual(o.providerDate,null); assert.ok(!('evil' in o));
  const p=call('_normalizeEarningsOverride',{mode:'none',date:'2027-01-28',hour:'amc',providerDate:'2026-12-01'});
  assert.strictEqual(p.date,null); assert.strictEqual(p.hour,null);
});
test('a corrupt stored override is ignored by the resolver (provider shown)',()=>{
  S_set('earnings_override_GLW',{mode:'date',date:'nope'});
  assert.strictEqual(resolve('GLW',[row('2027-04-26')]).source,'provider');
});

// ============================================================================
section('Strip rendering (real _earningsStripHtml)');
const strip=snap=>call('_earningsStripHtml',snap);
test('provider date: shows the date, a Correct link, no manual tag',()=>{
  S_set('snap_CRWD',{ticker:'CRWD'});
  const h=strip({ticker:'CRWD',earningsDate:'2026-12-01',earningsHour:'amc',earningsSource:'provider'});
  assert.ok(h.includes('Earnings: 2026-12-01 (after close)')); assert.ok(h.includes('Correct')); assert.ok(h.includes("openUpcomingEarningsModal('CRWD')"));
  assert.ok(!h.includes('manual'));
});
test('no date and no override (e.g. an ETF): renders nothing, as before',()=>{
  assert.strictEqual(strip({ticker:'VTI',earningsDate:null,earningsSource:'provider'}),'');
  assert.strictEqual(strip({ticker:'VTI'}),'');
});
test('manual date: manual tag, provider line, Change and Reset links',()=>{
  const h=strip({ticker:'GLW',earningsDate:'2027-01-28',earningsHour:'amc',earningsSource:'manual',earningsManualKind:'date',earningsProviderDate:'2027-04-26'});
  assert.ok(h.includes('manual')); assert.ok(h.includes('Provider says 2027-04-26')); assert.ok(h.includes('Reset')); assert.ok(h.includes('Change'));
  assert.ok(!h.includes('Provider now shows'));
});
test('manual date with a changed provider date: Use it and Keep mine',()=>{
  const h=strip({ticker:'GLW',earningsDate:'2027-01-28',earningsSource:'manual',earningsManualKind:'date',earningsProviderDate:'2027-01-30',earningsProviderChange:'2027-01-30'});
  assert.ok(h.includes('Provider now shows 2027-01-30')); assert.ok(h.includes('Use it')); assert.ok(h.includes('Keep mine'));
  assert.ok(h.includes("_keepUpcomingEarnings('GLW')")); assert.ok(h.includes("_resetUpcomingEarnings('GLW')"));
});
test('manual date, provider lists nothing: says so',()=>{
  const h=strip({ticker:'GLW',earningsDate:'2027-01-28',earningsSource:'manual',earningsManualKind:'date',earningsProviderDate:null});
  assert.ok(h.includes('Provider lists no date'));
});
test('already reported: "none upcoming" with the hidden provider date and Reset',()=>{
  const h=strip({ticker:'CRWD',earningsDate:null,earningsSource:'manual',earningsManualKind:'none',earningsProviderDate:'2026-12-01'});
  assert.ok(h.includes('Earnings: none upcoming')); assert.ok(h.includes('Hid provider date 2026-12-01')); assert.ok(h.includes('Reset')); assert.ok(h.includes('manual'));
});
test('gap hint appears in the strip for the Apr 26 provider date',()=>{
  corning();
  const h=strip({ticker:'GLW',earningsDate:'2027-04-26',earningsHour:null,earningsSource:'provider'});
  assert.ok(h.includes('181 days after the last report (usually about 90)'),h);
});
test('no gap hint for a normal 93-day gap',()=>{
  corning();
  assert.ok(!strip({ticker:'GLW',earningsDate:'2027-01-28',earningsSource:'provider'}).includes('days after the last report'));
});
test('markup is escaped: a hostile date string cannot inject HTML',()=>{
  const h=strip({ticker:'GLW',earningsDate:'<img src=x onerror=alert(1)>',earningsSource:'provider'});
  assert.ok(!h.includes('<img')); assert.ok(h.includes('&lt;img'));
});

// ============================================================================
section('Source guards');
const PF=src('js/prefetch.js'), TK=src('js/ticker.js'), ST=src('js/settings.js'), HP=src('js/helpers.js'), IDX=src('index.html');
test('no inline "first future calendar row" picks remain in the three writers',()=>{
  for(const [n,t] of [['prefetch.js',PF],['ticker.js',TK]]){
    assert.ok(!/_futE\[0\]|\bfutE\[0\]|_pfFutE|_rFutE/.test(t),n+' still has an inline earliest-row pick');
    assert.ok(!/earningsCalendar\|\|\[\]\)\s*\.filter\(e=>e\.date>=_todayET\(\)\)/.test(t.replace(/\s+/g,' ')),n+' still filters the calendar inline');
  }
});
test('all three snap writers spread _earningsSnapFields and all three pending saves use the resolver',()=>{
  assert.strictEqual((PF.match(/\.\.\._earningsSnapFields\(/g)||[]).length,1);
  assert.strictEqual((TK.match(/\.\.\._earningsSnapFields\(/g)||[]).length,2);
  assert.strictEqual((PF.match(/_resolveUpcomingEarnings\(t,/g)||[]).length,2);   // snap + pending
  assert.strictEqual((TK.match(/_resolveUpcomingEarnings\(t,/g)||[]).length,4);   // loadTicker snap+pending, refreshSingleTicker snap+pending
});
test('settings: export includes the key, cleanup spares it, import validates it',()=>{
  assert.ok(/_k\.startsWith\('earnings_override_'\)/.test(ST));
  assert.ok(/k\.startsWith\('earnings_override_'\)\)continue/.test(ST));
  assert.ok(/\^earnings_override_\[A-Za-z0-9\^\.-\]\{1,15\}\$\/\.test\(k\), validate:_normalizeEarningsOverride/.test(ST));
});
test('new modal element ids are unique in ticker.js and do not collide with index.html',()=>{
  const ids=['earn-up-modal','earn-up-opt-date','earn-up-opt-none','earn-up-datebox','earn-up-date','earn-up-hour-bmo','earn-up-hour-amc','earn-up-hour-unk'];
  for(const id of ids){
    const defs=(TK.match(new RegExp('(id="'+id+'"|\\.id=\''+id+'\')','g'))||[]).length;
    assert.strictEqual(defs,1,id+' defined '+defs+' times in ticker.js');
    assert.ok(!IDX.includes('id="'+id+'"'),id+' collides with index.html');
  }
});
test('the old unconditional strip markup is gone',()=>{
  assert.ok(!/earnings-warn" style="margin-top:10px">Earnings: \$\{snap\.earningsDate\}/.test(TK));
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail?1:0);
