#!/usr/bin/env node
'use strict';
// tests/intraday-refresh-559.test.js -- build 559.
//
// Bug fixed: entering the Ticker tab with an expired cache re-fetched the price
// (loadTicker) but not the 5-minute bars the sparkline draws, so a fresh price
// sat next to an old chart. And the sparkline itself had no age check, so any
// stale intraday cache (watchlist chips included) was drawn as if it were today.
//
// Runs the ACTUAL shipped helpers.js / ui.js, the real _sparklineHtml from
// watchlist.js, and the real loadTicker (extracted from ticker.js) end to end
// with stubbed network calls. Session times are hand-checked UTC instants
// (9:30am ET = 14:30 UTC in November/EST, 13:30 UTC in late October/EDT).
// Usage: node tests/intraday-refresh-559.test.js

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
const ctx=vm.createContext({console,localStorage:makeLocalStorage(),window:{scrollY:0,scrollTo(){},addEventListener(){}},toast:()=>{},
  setTimeout:()=>1,setInterval:()=>1,requestAnimationFrame:f=>f(),navigator:{onLine:true},
  document:{getElementById:()=>null,querySelector:()=>null,querySelectorAll:()=>[],addEventListener(){},createElement:()=>({style:{}})}});
for(const f of ['js/storage.js','js/helpers.js','js/ui.js']) vm.runInContext(src(f),ctx,{filename:f});
vm.runInContext("var currentTicker=''; var currentBBSpan='6m'; var currentRPSpan='2y'; var tzPref='PT';",ctx); // tzPref is a documented app global read by nowPT()
const run=code=>vm.runInContext(code,ctx);
function call(fn,...args){ ctx.__a=args; return vm.runInContext(`${fn}(...__a)`,ctx); }
function setNow(ms){ run('Date.now=()=>'+ms); }
function putCache(key,obj){ ctx.__o=obj; run(`S.set('${key}',__o)`); }
function getCache(key){ return JSON.parse(run(`JSON.stringify(S.get('${key}'))`)); }

function extractFn(code,name){
  const a=code.indexOf('async function '+name+'('),b=code.indexOf('function '+name+'(');
  const start=a>=0?a:b;
  if(start<0)throw new Error('cannot find '+name);
  let i=code.indexOf('{',start),depth=0;
  for(;i<code.length;i++){ if(code[i]==='{')depth++; else if(code[i]==='}'){depth--; if(depth===0){i++;break;}} }
  return code.slice(start,i);
}
const TICKER=src('js/ticker.js'),WATCHLIST=src('js/watchlist.js'),PREFETCH=src('js/prefetch.js'),HELPERS=src('js/helpers.js'),UI=src('js/ui.js'),INDEX=src('index.html');
vm.runInContext(extractFn(WATCHLIST,'_sparklineHtml'),ctx,{filename:'watchlist.js:_sparklineHtml'});

let pass=0,fail=0;
const queue=[];
function test(name,fn){ queue.push({name,fn}); }
function section(name){ queue.push({section:name}); }

// ============================================================================
section('_lastSessionStartEpoch (hand-checked 9:30am ET opens)');
const ss=ms=>call('_lastSessionStartEpoch',ms);
test('Saturday Nov 28 and Monday pre-market resolve to the previous trading day\'s open',()=>{
  assert.strictEqual(ss(utc(2026,11,28,18,0)),utc(2026,11,27,14,30));  // Fri Nov 27 (early-close day, but it did open)
  assert.strictEqual(ss(utc(2026,11,16,12,0)),utc(2026,11,13,14,30));  // Mon 7am -> Fri Nov 13
});
test('the open itself is the boundary: Mon 9:29am is still Friday\'s session, 9:30am is Monday\'s',()=>{
  assert.strictEqual(ss(utc(2026,11,16,14,29)),utc(2026,11,13,14,30));
  assert.strictEqual(ss(utc(2026,11,16,14,30)),utc(2026,11,16,14,30));
});
test('holidays are skipped: Thanksgiving Thursday resolves to Wednesday\'s open',()=>{
  assert.strictEqual(ss(utc(2026,11,26,15,0)),utc(2026,11,25,14,30));
});
test('the day after Thanksgiving opens at 9:30 like any other day; Christmas weekend resolves to Thu Dec 24',()=>{
  assert.strictEqual(ss(utc(2026,11,27,14,30)),utc(2026,11,27,14,30));
  assert.strictEqual(ss(utc(2026,12,26,12,0)),utc(2026,12,24,14,30));
});
test('EDT: Fri Oct 30 at 9:29am EDT is still Thursday\'s session (13:29 UTC), 9:30am EDT is Friday\'s (13:30 UTC)',()=>{
  assert.strictEqual(ss(utc(2026,10,30,13,29)),utc(2026,10,29,13,30));
  assert.strictEqual(ss(utc(2026,10,30,13,30)),utc(2026,10,30,13,30));
});

// ============================================================================
section('_intradayCacheIsCurrent');
const cur=(cache,now)=>{ ctx.__c=cache; return call('_intradayCacheIsCurrent',ctx.__c,now); };
const SAT=utc(2026,11,28,18,0);
const mk=(lastBarMs,extra)=>Object.assign({closes:[10,10.1,10.2],timestamps:[lastBarMs-600000,lastBarMs-300000,lastBarMs]},extra||{});
test('Friday\'s chart is current all weekend; Wednesday\'s is not',()=>{
  assert.strictEqual(cur(mk(utc(2026,11,27,17,55)),SAT),true);
  assert.strictEqual(cur(mk(utc(2026,11,25,20,55)),SAT),false);
});
test('Monday pre-market (7am): Friday\'s chart still shows; from the 9:30am open it hides until refreshed',()=>{
  const fri=mk(utc(2026,11,13,20,55));
  assert.strictEqual(cur(fri,utc(2026,11,16,12,0)),true);
  assert.strictEqual(cur(fri,utc(2026,11,16,14,29)),true);
  assert.strictEqual(cur(fri,utc(2026,11,16,14,35)),false);
});
test('during the session, today\'s bars are current',()=>{
  assert.strictEqual(cur(mk(utc(2026,11,16,14,55)),utc(2026,11,16,15,0)),true);
});
test('a trailing null bar is skipped: the last REAL bar decides (a null bar stamped in the new session must not make an old chart look current)',()=>{
  const now=utc(2026,11,16,14,50); // Monday 9:50am ET; the session began at 14:30 UTC
  const c={closes:[10,10.1,null],timestamps:[utc(2026,11,13,20,50),utc(2026,11,13,20,55),utc(2026,11,16,14,45)]};
  assert.strictEqual(cur(c,now),false,'last real bar is Friday');
  const c2={closes:[null,10.1,10.2],timestamps:[utc(2026,11,16,14,30),utc(2026,11,16,14,35),utc(2026,11,16,14,40)]};
  assert.strictEqual(cur(c2,now),true,'leading nulls are fine');
});
test('the session-start boundary is inclusive: a last bar at exactly 9:30:00 counts, one millisecond earlier does not',()=>{
  const now=utc(2026,11,16,14,50),start=utc(2026,11,16,14,30);
  assert.strictEqual(cur({closes:[10,10.1],timestamps:[start-300000,start]},now),true);
  assert.strictEqual(cur({closes:[10,10.1],timestamps:[start-300000,start-1]},now),false);
});
test('timestamps may be Date objects or epoch SECONDS; both are understood',()=>{
  const bars=[utc(2026,11,27,17,50),utc(2026,11,27,17,55)];
  ctx.__d=bars.map(b=>b); run('__d=__d.map(b=>new Date(b))');
  const withDates={closes:[10,10.1],timestamps:ctx.__d};
  assert.strictEqual(call('_intradayCacheIsCurrent',withDates,SAT),true);
  assert.strictEqual(cur({closes:[10,10.1],timestamps:bars.map(b=>b/1000)},SAT),true);
  assert.strictEqual(cur({closes:[10,10.1],timestamps:[utc(2026,11,25,20,50)/1000,utc(2026,11,25,20,55)/1000]},SAT),false);
});
test('a cache with no timestamps falls back to its fetch time; no usable time at all -> not current; no cache -> not current',()=>{
  assert.strictEqual(cur({closes:[10,10.1],timestamps:null,tsEpoch:utc(2026,11,27,22,30)},SAT),true);
  assert.strictEqual(cur({closes:[10,10.1],timestamps:null,tsEpoch:utc(2026,11,25,22,30)},SAT),false);
  assert.strictEqual(cur({closes:[10,10.1],timestamps:null},SAT),false);
  assert.strictEqual(cur({closes:[10,10.1],timestamps:['x',NaN]},SAT),false);
  assert.strictEqual(cur(null,SAT),false); assert.strictEqual(cur(undefined,SAT),false);
});

// ============================================================================
section('_sparklineHtml (the real function)');
function spark(ticker,cache,now,snap){
  setNow(now);
  if(cache){ putCache('intraday_'+ticker,cache); } else run(`localStorage.removeItem('intraday_${ticker}')`);
  if(snap) putCache('snap_'+ticker,snap);
  return call('_sparklineHtml',ticker);
}
const bars=(startMs,n)=>({closes:Array.from({length:n},(_,i)=>100+i*0.1),timestamps:Array.from({length:n},(_,i)=>startMs+i*300000)});
test('a current chart draws (svg + polyline); the same data is hidden once a newer session has started',()=>{
  const fri=bars(utc(2026,11,13,14,30),78);
  const weekend=spark('SP1',fri,utc(2026,11,15,18,0),{prevClose:99});
  assert.ok(weekend.includes('<svg')&&weekend.includes('<polyline'),weekend);
  assert.strictEqual(spark('SP1',fri,utc(2026,11,16,14,35),{prevClose:99}),'');
});
test('Friday\'s chart shows in Monday pre-market (7am) and not at 9:35am',()=>{
  const fri=bars(utc(2026,11,13,14,30),78);
  assert.ok(spark('SP2',fri,utc(2026,11,16,12,0),{prevClose:99}).includes('<svg'));
  assert.strictEqual(spark('SP2',fri,utc(2026,11,16,14,35),{prevClose:99}),'');
});
test('a refreshed chart draws again at the open; old behaviors still hold (missing/short cache -> empty)',()=>{
  const mon=bars(utc(2026,11,16,14,30),3);
  assert.ok(spark('SP3',mon,utc(2026,11,16,14,50),{prevClose:99}).includes('<svg'));
  assert.strictEqual(spark('SP4',null,utc(2026,11,16,14,50)),'');
  assert.strictEqual(spark('SP5',{closes:[1],timestamps:[utc(2026,11,16,14,30)]},utc(2026,11,16,14,50)),'');
});
test('a legacy cache (no timestamps) uses its fetch time and still draws index-based',()=>{
  const legacy={closes:[100,100.5,101,100.8],timestamps:null,tsEpoch:utc(2026,11,13,22,0)};
  assert.ok(spark('SP6',legacy,utc(2026,11,15,18,0),{prevClose:99}).includes('<svg'));
  assert.strictEqual(spark('SP6',legacy,utc(2026,11,17,15,0),{prevClose:99}),'');
});

// ============================================================================
section('_storeIntradayCache (the shared writer)');
const store=(t,res)=>call('_storeIntradayCache',t,res);
test('valid response: written with closes, timestamps in ms, nowPT string and tsEpoch; returns true',()=>{
  setNow(utc(2026,11,16,15,0));
  ctx.__r={closes:[1,2,3],timestamps:[1000,2000,3000]};
  assert.strictEqual(call('_storeIntradayCache','WR1',ctx.__r),true);
  const c=getCache('intraday_WR1');
  assert.deepStrictEqual([c.closes,c.timestamps,c.tsEpoch,typeof c.ts],[[1,2,3],[1000,2000,3000],utc(2026,11,16,15,0),'string']);
});
test('Date timestamps are stored as ms; missing timestamps are stored as null',()=>{
  run("__r={closes:[1,2],timestamps:[new Date(5000),new Date(6000)]}"); assert.strictEqual(call('_storeIntradayCache','WR2',run('__r')),true);
  assert.deepStrictEqual(getCache('intraday_WR2').timestamps,[5000,6000]);
  assert.strictEqual(store('WR3',{closes:[1,2]}),true); assert.strictEqual(getCache('intraday_WR3').timestamps,null);
});
test('a failed or empty response (null, no closes, one bar, non-array) writes NOTHING and keeps the old cache',()=>{
  putCache('intraday_KEEP',{closes:[9,9.5],timestamps:[1,2],ts:'old',tsEpoch:1});
  for(const bad of [null,undefined,{},{closes:[]},{closes:[1]},{closes:'12'}]) assert.strictEqual(store('KEEP',bad),false,JSON.stringify(bad));
  assert.deepStrictEqual(getCache('intraday_KEEP').closes,[9,9.5]);
});

// ============================================================================
section('The real loadTicker: the 5-minute fetch is in the parallel batch and is saved');
vm.runInContext(TICKER,ctx,{filename:'js/ticker.js'}); // the whole real file: loadTicker and every helper it calls
const hang=()=>new Promise(()=>{});
function loadRun({intraday,priorIntraday}){
  const calls=[];
  const content={innerHTML:''};
  ctx.document.getElementById=id=>id==='ticker-select'?{value:'WELL'}:id==='options-ticker-select'?{value:''}:id==='ticker-content'?content:({style:{},classList:{add(){},remove(){}},querySelector(){return null},innerHTML:'',textContent:'',value:''});
  ctx.restoreTickerFromCache=()=>{}; ctx.showOfflineBanner=()=>{}; ctx.clearOptionsState=()=>{}; ctx._renderContextBar=()=>{};
  ctx.renderTickerContent=()=>{}; ctx._todayET=()=>'2026-11-16';
  ctx.fh=async()=>({earningsCalendar:[]}); ctx._tkTimeout=p=>p;
  ctx.fetchAfterHoursPrice=async()=>({price:246.18,prevClose:245.14,change:1.04,changePct:0.42,marketState:'REGULAR',hasExtended:false});
  ctx.fetchQuoteSummary=async()=>null;
  const D=n=>new Date(utc(2026,11,16,14,30)+n*300000);
  ctx.yahooHistory=(sym,range,interval)=>{
    calls.push(sym+'|'+range+'|'+interval);
    if(range==='2y')return Promise.resolve({timestamps:[D(0),D(1)],closes:[100,101],volumes:[1,1]});
    if(range==='1d'&&interval==='5m'){ return typeof intraday==='function'?intraday():Promise.resolve(intraday); }
    return Promise.resolve(null);
  };
  run("currentTicker='WELL'; var _holdIntraday=null;");
  run("localStorage.removeItem('snap_WELL');localStorage.removeItem('intraday_WELL')");
  if(priorIntraday) putCache('intraday_WELL',priorIntraday);
  setNow(utc(2026,11,16,15,0));
  const p=run('loadTicker()');
  return{calls,promise:p.catch(()=>{})};
}
const FRESHBARS=()=>({closes:[246,246.5,247],timestamps:[new Date(utc(2026,11,16,14,30)),new Date(utc(2026,11,16,14,35)),new Date(utc(2026,11,16,14,40))]});
test('both Yahoo history requests (2y daily and 1d 5m) are issued in the SAME synchronous batch, before either resolves',async()=>{
  const r=loadRun({intraday:FRESHBARS()});
  assert.deepStrictEqual(r.calls.sort(),['WELL|1d|5m','WELL|2y|1d']); // both already requested when loadTicker() returned its promise
  await r.promise;
});
test('the fetched 5-minute bars are saved to intraday_<ticker> (closes, ms timestamps, fetch time)',async()=>{
  const r=loadRun({intraday:FRESHBARS(),priorIntraday:{closes:[1,2],timestamps:[1,2],ts:'old',tsEpoch:1}});
  await r.promise;
  const c=getCache('intraday_WELL');
  assert.deepStrictEqual(c.closes,[246,246.5,247]);
  assert.deepStrictEqual(c.timestamps,[utc(2026,11,16,14,30),utc(2026,11,16,14,35),utc(2026,11,16,14,40)]);
  assert.strictEqual(c.tsEpoch,utc(2026,11,16,15,0));
});
test('the intraday fetch FAILING (rejects) leaves the previous cache untouched and the load still saves the price',async()=>{
  const prior={closes:[9,9.5],timestamps:[1,2],ts:'old',tsEpoch:1};
  const r=loadRun({intraday:()=>Promise.reject(new Error('boom')),priorIntraday:prior});
  await r.promise;
  assert.deepStrictEqual(getCache('intraday_WELL').closes,[9,9.5]);
  assert.strictEqual(getCache('snap_WELL').price,246.18,'the price still refreshed');
});
test('an empty or single-bar response also leaves the previous cache untouched',async()=>{
  for(const resp of [null,{closes:[],timestamps:[]},{closes:[5],timestamps:[new Date(1)]}]){
    const r=loadRun({intraday:resp,priorIntraday:{closes:[9,9.5],timestamps:[1,2],ts:'old',tsEpoch:1}});
    await r.promise; assert.deepStrictEqual(getCache('intraday_WELL').closes,[9,9.5],JSON.stringify(resp));
  }
});

// ============================================================================
section('Wiring (guards against the three writers drifting apart again)');
test('loadTicker destructures idRes from the batch and saves it BEFORE the page renders',()=>{
  const body=TICKER.slice(TICKER.indexOf('async function loadTicker()'),TICKER.indexOf('async function refreshSingleTicker'));
  assert.ok(body.includes('let earnings,upgrades,ah,qs,h2,idRes;'));
  assert.ok(body.includes("yahooHistory(t,'1d','5m')")&&body.includes('[ah,qs,h2,idRes]'));
  const save=body.indexOf('_storeIntradayCache(t,idRes)'),render=body.indexOf('renderTickerContent(');
  assert.ok(save>0&&render>0&&save<render,'save at '+save+', render at '+render);
});
test('refreshSingleTicker and Prefetch All use the shared writer; no other code writes intraday_',()=>{
  assert.ok(TICKER.includes('_storeIntradayCache(t,_idRes);'));
  assert.ok(PREFETCH.includes('if(_storeIntradayCache(t,_idRes))_health.tickers[t].intraday=true;'));
  const writers=['js/ticker.js','js/prefetch.js','js/watchlist.js','js/ui.js','js/options.js','js/dashboard.js','js/etf.js','js/market.js','js/income.js','js/settings.js'].filter(f=>fs.existsSync(path.join(ROOT,f))&&src(f).includes("S.set('intraday_'"));
  assert.deepStrictEqual(writers,[]);
  assert.strictEqual((HELPERS.match(/S\.set\('intraday_'/g)||[]).length,1);
});
test('the sparkline checks the cache age before drawing',()=>{
  const fn=extractFn(WATCHLIST,'_sparklineHtml');
  assert.ok(fn.includes('_intradayCacheIsCurrent(cache)'));
  assert.ok(fn.indexOf('_intradayCacheIsCurrent(cache)')<fn.indexOf('const closes ='));
});
test('Build 559 bookkeeping: sw build >= 559, Release Notes v4.4.11 above v4.4.10',()=>{
  const sw=src('sw.js'); assert.ok(Number(sw.match(/const APP_BUILD = (\d+)/)[1])>=559);
  assert.strictEqual(sw.match(/income-engine-v(\d+)/)[1],sw.match(/const APP_BUILD = (\d+)/)[1]);
  const i11=INDEX.indexOf('\nv4.4.11 -- 2026-11-'),i10=INDEX.indexOf('\nv4.4.10 -- 2026-11-');
  assert.ok(i11>0&&i11<i10); assert.ok(INDEX.indexOf('Service worker: v559')>0);
});

// ============================================================================
(async()=>{
  for(const q of queue){
    if(q.section){ console.log('\n== '+q.section+' =='); continue; }
    try{ await q.fn(); pass++; console.log('  ok  --',q.name); }
    catch(e){ fail++; console.log('FAIL  --',q.name); console.log('      '+(e&&e.stack?e.stack.split('\n').slice(0,4).join('\n      '):e)); }
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail?1:0);
})();
