// Income Engine -- ui.js
// UI helpers: market banner, status indicators, toast, tab navigation.
// Globals used: tzPref, offlineMode, vixThreshold, currentTicker, watchlist, S
// Dependencies: helpers.js, storage.js

// ── NYSE Holiday computation ──────────────────────────────────────────────────
// Replaces the old hardcoded NYSE_HOLIDAYS Set with a function that computes
// holidays algorithmically for any year.  No maintenance required, works
// offline forever.
//
// Observation rule (same for all NYSE holidays):
//   If the holiday falls on Saturday → observed Friday
//   If the holiday falls on Sunday   → observed Monday
//
// Rules by holiday:
//   New Year's Day   Jan 1 (observed)
//   MLK Day          3rd Monday of January
//   Presidents' Day  3rd Monday of February
//   Good Friday      Friday before Easter (computed via Anonymous Gregorian)
//   Memorial Day     last Monday of May
//   Juneteenth       Jun 19 (observed) -- if Sat → Fri Jun 18, if Sun → Mon Jun 20
//   Independence Day Jul 4 (observed)
//   Labor Day        1st Monday of September
//   Thanksgiving     4th Thursday of November
//   Christmas        Dec 25 (observed)

function _observed(date){
  // Returns the NYSE-observed date for a holiday that falls on a fixed calendar date.
  // date is a Date object at noon UTC to avoid DST edge cases.
  const dow=date.getUTCDay(); // 0=Sun 6=Sat
  if(dow===6)return new Date(Date.UTC(date.getUTCFullYear(),date.getUTCMonth(),date.getUTCDate()-1));
  if(dow===0)return new Date(Date.UTC(date.getUTCFullYear(),date.getUTCMonth(),date.getUTCDate()+1));
  return date;
}

function _nthWeekday(year,month,weekday,n){
  // Returns the date of the nth occurrence of weekday (0=Sun..6=Sat)
  // in the given month (0-indexed) of year.
  // n=1 → first, n=2 → second, etc.
  // n=-1 → last occurrence.
  if(n>0){
    const first=new Date(Date.UTC(year,month,1));
    const diff=(weekday-first.getUTCDay()+7)%7;
    return new Date(Date.UTC(year,month,1+diff+(n-1)*7));
  }else{
    // last occurrence: start from end of month
    const last=new Date(Date.UTC(year,month+1,0)); // last day of month
    const diff=(last.getUTCDay()-weekday+7)%7;
    return new Date(Date.UTC(year,month,last.getUTCDate()-diff));
  }
}

function _easter(year){
  // Anonymous Gregorian algorithm -- returns Easter Sunday as a UTC noon Date.
  const a=year%19;
  const b=Math.floor(year/100);
  const c=year%100;
  const d=Math.floor(b/4);
  const e=b%4;
  const f=Math.floor((b+8)/25);
  const g=Math.floor((b-f+1)/3);
  const h=(19*a+b-d-g+15)%30;
  const i=Math.floor(c/4);
  const k=c%4;
  const l=(32+2*e+2*i-h-k)%7;
  const m=Math.floor((a+11*h+22*l)/451);
  const month=Math.floor((h+l-7*m+114)/31)-1; // 0-indexed
  const day=((h+l-7*m+114)%31)+1;
  return new Date(Date.UTC(year,month,day));
}

function _computeNYSEHolidays(year){
  // Returns a Set of 'YYYY-MM-DD' strings for NYSE holidays in the given year.
  const holidays=new Set();

  function add(date){
    // date is a Date object -- store as YYYY-MM-DD
    const y=date.getUTCFullYear();
    const m=String(date.getUTCMonth()+1).padStart(2,'0');
    const d=String(date.getUTCDate()).padStart(2,'0');
    holidays.add(`${y}-${m}-${d}`);
  }

  // New Year's Day -- Jan 1 (observed)
  add(_observed(new Date(Date.UTC(year,0,1))));

  // MLK Day -- 3rd Monday of January
  add(_nthWeekday(year,0,1,3));

  // Presidents' Day -- 3rd Monday of February
  add(_nthWeekday(year,1,1,3));

  // Good Friday -- Friday before Easter Sunday
  const easter=_easter(year);
  const goodFriday=new Date(Date.UTC(easter.getUTCFullYear(),easter.getUTCMonth(),easter.getUTCDate()-2));
  add(goodFriday);

  // Memorial Day -- last Monday of May
  add(_nthWeekday(year,4,1,-1));

  // Juneteenth -- Jun 19 (observed)
  // If Sat → observed Fri Jun 18; if Sun → observed Mon Jun 20
  add(_observed(new Date(Date.UTC(year,5,19))));

  // Independence Day -- Jul 4 (observed)
  add(_observed(new Date(Date.UTC(year,6,4))));

  // Labor Day -- 1st Monday of September
  add(_nthWeekday(year,8,1,1));

  // Thanksgiving -- 4th Thursday of November
  add(_nthWeekday(year,10,4,4));

  // Christmas -- Dec 25 (observed)
  add(_observed(new Date(Date.UTC(year,11,25))));

  return holidays;
}

// Cache computed holiday sets by year so we don't recompute on every banner tick.
const _holidayCache={};

function isNYSEHoliday(etDateObj){
  // etDateObj is a Date object; we check its calendar date in ET.
  const fmt=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'});
  const parts=fmt.formatToParts(etDateObj);
  const y=parseInt(parts.find(p=>p.type==='year').value);
  const mo=parts.find(p=>p.type==='month').value;
  const da=parts.find(p=>p.type==='day').value;
  if(!_holidayCache[y])_holidayCache[y]=_computeNYSEHolidays(y);
  return _holidayCache[y].has(`${y}-${mo}-${da}`);
}

// ── Market state ──────────────────────────────────────────────────────────────

function getETComponents(){
  const now=new Date();
  const fmt=new Intl.DateTimeFormat('en-US',{
    timeZone:'America/New_York',
    hour:'2-digit',minute:'2-digit',second:'2-digit',
    weekday:'short',year:'numeric',month:'2-digit',day:'2-digit',
    hour12:false
  });
  const parts=fmt.formatToParts(now);
  const get=type=>parseInt(parts.find(p=>p.type===type)?.value||'0');
  const getStr=type=>parts.find(p=>p.type===type)?.value||'';
  let hour=get('hour');
  if(hour===24)hour=0;
  const min=get('minute');
  const sec=get('second');
  const weekday=getStr('weekday');
  const isWeekend=(weekday==='Sun'||weekday==='Sat');
  return{now,hour,min,sec,isWeekend,totalMins:hour*60+min};
}

function getMarketState(){
  const et=getETComponents();
  const{now,hour,min,sec,isWeekend,totalMins}=et;
  if(isWeekend)return{state:'closed',reason:'weekend',now,sec};
  if(isNYSEHoliday(now))return{state:'closed',reason:'holiday',now,sec};
  const closeMins=_getSessionCloseMins(now); // 960 normally, 780 on early-close days
  if(totalMins>=570&&totalMins<closeMins)return{state:'open',totalMins,sec,now};
  if(totalMins>=240&&totalMins<570)return{state:'premarket',totalMins,sec,now};
  if(totalMins>=closeMins&&totalMins<1200)return{state:'afterhours',totalMins,sec,now};
  return{state:'closed',reason:'overnight',now,sec};
}

// Returns the closing time of the NYSE session in ET minutes since midnight.
// Normal close: 960 (4:00pm ET). Early close: 780 (1:00pm ET, 10:00am PT).
// NYSE has exactly three kinds of early-close day:
//   - the day after Thanksgiving (always a Friday);
//   - Dec 24, when it falls Mon-Thu (on a Friday it is the observed Christmas
//     holiday, and on a weekend there is no session);
//   - Jul 3, when it falls Mon-Thu, i.e. Jul 4 is Tue-Fri (on a Friday it is the
//     observed holiday; when Jul 4 is a Sunday, the Friday Jul 2 is a FULL day).
// New Year's Eve is NOT an NYSE early close (that is the bond market's schedule).
// Callers check weekends and isNYSEHoliday() separately; this only answers
// "if the market is open on this date, when does it close?".
const SESSION_CLOSE_NORMAL_MINS=960;
const SESSION_CLOSE_EARLY_MINS=780;
function _getSessionCloseMins(etDateObj){
  const fmt=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',month:'numeric',day:'numeric',year:'numeric'});
  const parts=fmt.formatToParts(etDateObj);
  const mo=parseInt(parts.find(p=>p.type==='month').value);
  const dy=parseInt(parts.find(p=>p.type==='day').value);
  const yr=parseInt(parts.find(p=>p.type==='year').value);
  const dow=new Date(Date.UTC(yr,mo-1,dy)).getUTCDay(); // weekday of this ET calendar date (0=Sun..6=Sat)
  const monToThu=dow>=1&&dow<=4;
  if(mo===11&&dy===_nthWeekday(yr,10,4,4).getUTCDate()+1)return SESSION_CLOSE_EARLY_MINS; // day after Thanksgiving
  if(mo===12&&dy===24&&monToThu)return SESSION_CLOSE_EARLY_MINS; // Christmas Eve
  if(mo===7&&dy===3&&monToThu)return SESSION_CLOSE_EARLY_MINS; // Jul 3 before a weekday Independence Day
  return SESSION_CLOSE_NORMAL_MINS;
}

function minsToHHMM(m){const h=Math.floor(m/60);const mm=m%60;return h>0?`${h}h ${mm}m`:`${mm}m`;}

function secsToMMSS(s){return `${Math.floor(s/60)}:${String(s%60).padStart(2,'0')}`;}

function updateMarketBanner(){
  const banner=document.getElementById('market-status-banner');
  const ms=getMarketState();
  const tz=typeof tzPref!=='undefined'?(tzPref==='PT'?'America/Los_Angeles':tzPref==='UTC'?'UTC':Intl.DateTimeFormat().resolvedOptions().timeZone):'America/Los_Angeles';
  const tzLabel=typeof tzPref!=='undefined'?(tzPref==='UTC'?'UTC':tzPref==='local'?'local':'PT'):'PT';

  if(ms.state==='open'){
    const minsLeft=_getSessionCloseMins(ms.now)-ms.totalMins; // real close: 4pm ET, or 1pm ET on early-close days
    const secsLeft=minsLeft*60-ms.sec;
    const inFinal10=minsLeft<=10;
    banner.className='mkt-open';
    const closeTime=new Date(ms.now.getTime()+secsLeft*1000);
    const closeFmt=new Intl.DateTimeFormat('en-US',{timeZone:tz,hour:'numeric',minute:'2-digit',hour12:true});
    const closeStr=closeFmt.format(closeTime);
    if(inFinal10){
      banner.textContent=`MARKET OPEN -- closes in ${secsToMMSS(secsLeft)} (at ${closeStr} ${tzLabel})`;
    }else{
      banner.textContent=`MARKET OPEN -- closes in ${minsToHHMM(minsLeft)} (at ${closeStr} ${tzLabel})`;
    }
  }else if(ms.state==='premarket'){
    const minsUntilOpen=570-ms.totalMins;
    const openTime=new Date(ms.now.getTime()+minsUntilOpen*60000);
    const openFmt=new Intl.DateTimeFormat('en-US',{timeZone:tz,hour:'numeric',minute:'2-digit',hour12:true});
    banner.className='mkt-prepost';
    banner.textContent=`Pre-market -- opens in ${minsToHHMM(minsUntilOpen)} (at ${openFmt.format(openTime)} ${tzLabel})`;
  }else if(ms.state==='afterhours'){
    const minsLeft=1200-ms.totalMins;
    banner.className='mkt-prepost';
    banner.textContent=`After-hours -- extended session ends in ${minsToHHMM(minsLeft)}`;
  }else{
    const now=ms.now;
    const etFmt2=new Intl.DateTimeFormat('en-US',{
      timeZone:'America/New_York',
      year:'numeric',month:'2-digit',day:'2-digit'
    });
    function make930ET(etDateStr){
      for(const offsetH of [4,5]){
        const utcH=9+offsetH;
        const candidate=new Date(`${etDateStr}T${String(utcH).padStart(2,'0')}:30:00Z`);
        const parts=new Intl.DateTimeFormat('en-US',{
          timeZone:'America/New_York',hour:'2-digit',minute:'2-digit',hour12:false
        }).formatToParts(candidate);
        const h=parseInt(parts.find(p=>p.type==='hour').value);
        const m=parseInt(parts.find(p=>p.type==='minute').value);
        if(h===9&&m===30)return candidate;
      }
      return new Date(`${etDateStr}T13:30:00Z`);
    }
    const todayParts=etFmt2.formatToParts(now);
    const etY=todayParts.find(p=>p.type==='year').value;
    const etMo=todayParts.find(p=>p.type==='month').value;
    const etDa=todayParts.find(p=>p.type==='day').value;
    let etDateStr=`${etY}-${etMo}-${etDa}`;
    let nextOpen=make930ET(etDateStr);
    if(nextOpen<=now){
      const d=new Date(nextOpen.getTime()+86400000);
      const p=etFmt2.formatToParts(d);
      etDateStr=`${p.find(q=>q.type==='year').value}-${p.find(q=>q.type==='month').value}-${p.find(q=>q.type==='day').value}`;
      nextOpen=make930ET(etDateStr);
    }
    let safety=0;
    while(safety<10){
      const wd=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',weekday:'short'}).format(nextOpen);
      if(wd==='Sat'||wd==='Sun'||isNYSEHoliday(nextOpen)){
        const d=new Date(nextOpen.getTime()+86400000);
        const p=etFmt2.formatToParts(d);
        etDateStr=`${p.find(q=>q.type==='year').value}-${p.find(q=>q.type==='month').value}-${p.find(q=>q.type==='day').value}`;
        nextOpen=make930ET(etDateStr);
        safety++;
      }else break;
    }
    const diffMs=nextOpen-now;
    const diffH=Math.floor(diffMs/3600000);
    const diffM=Math.floor((diffMs%3600000)/60000);
    const openDisplayFmt=new Intl.DateTimeFormat('en-US',{
      timeZone:tz,weekday:'short',month:'short',day:'numeric',
      hour:'numeric',minute:'2-digit',hour12:true
    });
    banner.className='mkt-closed';
    banner.textContent=`Market closed -- opens in ${diffH}h ${diffM}m (${openDisplayFmt.format(nextOpen)} ${tzLabel})`;
  }
  _updateHeaderTop();
}

function updateOnlineIndicator(){
  const el=document.getElementById('online-dot');
  if(!el)return;
  const isOn=navigator.onLine;
  el.title=isOn?'Online':'Offline -- showing cached data';
  el.style.color=isOn?'var(--green)':'var(--red)';
  // Full WiFi-signal icon when online; same shape dimmed with a diagonal
  // slash through it when offline -- a real shape difference, not just a
  // color swap, so it reads clearly at a glance (and doesn't rely on color
  // perception alone).
  el.innerHTML=isOn
    ? '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg" style="display:block"><circle cx="12" cy="19" r="1.6" fill="currentColor"/><path d="M8.5 15a5 5 0 017 0" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/><path d="M5 11.3a10 10 0 0114 0" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" opacity="0.75"/><path d="M1.5 7.6a15 15 0 0121 0" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" opacity="0.5"/></svg>'
    : '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg" style="display:block"><circle cx="12" cy="19" r="1.6" fill="currentColor" opacity="0.35"/><path d="M8.5 15a5 5 0 017 0" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" opacity="0.35"/><path d="M5 11.3a10 10 0 0114 0" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" opacity="0.25"/><path d="M1.5 7.6a15 15 0 0121 0" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" opacity="0.18"/><line x1="2" y1="2" x2="22" y2="22" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>';
}

function showOfflineBanner(fetchTs,fetchTsEpoch){
  if(navigator.onLine)return;
  const b=document.getElementById('offline-banner');
  const age=relAge(fetchTs,fetchTsEpoch);
  b.textContent=`Offline -- showing cached data${fetchTs?` from ${fetchTs}${age?' ('+age+')':''}`:''}.`;
  // Previously position:fixed, standalone outside the sticky header group --
  // on at least one real device this left a static, opaque gap at the very
  // top of the screen that didn't move with scroll, fully covering this
  // banner until the page was scrolled and back (reported: looked like a
  // black curtain being lifted/dropped over it). The market-status banner,
  // living inside #sticky-chrome the whole time, never had this problem.
  // Moved this banner inside that same container and off position:fixed
  // entirely instead of continuing to patch around it.
  b.classList.add('show');
  setTimeout(()=>b.classList.remove('show'),4500);
}

function _updateHeaderTop(){
  // sticky-chrome is a single unit -- just measure its total height
  // to position #income-acct-bar below it.
  _updateNavTop();
}

function _updateNavTop(){
  try{
    const chrome = document.getElementById('sticky-chrome');
    // The context bar is part of the chrome on the Ticker/Options tabs, but the
    // Income account bar (the only thing positioned from this number) shows on
    // the Income tab where the context bar is hidden -- so leave its height out,
    // or the Income bar would sit one bar-height too low whenever this runs
    // while the context bar is visible. offsetHeight is 0 while it is hidden.
    const ctxBar = document.getElementById('context-bar');
    const ctxBarH = ctxBar ? Math.ceil(ctxBar.offsetHeight||0) : 0;
    const chromeH = chrome ? Math.ceil(chrome.offsetHeight) - ctxBarH : 130;
    dbgLog('chromeH='+chromeH);
    if(chromeH < 40 || chromeH > 300) return;
    if(chromeH === window._cachedChromeH) return;
    window._cachedChromeH = chromeH;
    let styleEl = document.getElementById('_nav-top-style');
    if(!styleEl){
      styleEl = document.createElement('style');
      styleEl.id = '_nav-top-style';
      document.head.appendChild(styleEl);
    }
    styleEl.textContent = `#income-acct-bar { top: ${chromeH}px !important; }`;
  }catch(e){}
}

function updateVIXIndicator(vixValue){
  const tabBtn=document.getElementById('vix-tab-btn');
  const banner=document.getElementById('vix-status-banner');
  const existing=tabBtn?.querySelector('.vix-dot');
  if(existing)existing.remove();
  if(banner){banner.style.display='none';banner.className='';}
  if(!vixValue||vixValue<vixThreshold){
    _updateHeaderTop();
    return;
  }
  let dotClass,bannerClass,label;
  if(vixValue>=40){dotClass='vix-dot vix-dot-extreme';bannerClass='vix-status-extreme';label=`VIX ${vixValue.toFixed(1)} EXTREME`;}
  else if(vixValue>=30){dotClass='vix-dot vix-dot-high';bannerClass='vix-status-high';label=`VIX ${vixValue.toFixed(1)} FEAR SPIKE`;}
  else{dotClass='vix-dot vix-dot-elevated';bannerClass='vix-status-elevated';label=`VIX ${vixValue.toFixed(1)} ELEVATED`;}
  if(tabBtn){const dot=document.createElement('span');dot.className=dotClass;tabBtn.appendChild(dot);}
  if(banner){banner.textContent=label;banner.className=bannerClass;banner.style.display='block';}
  _updateHeaderTop();
}

function toast(msg,dur=2500){
  const el=document.getElementById('toast');
  el.style.whiteSpace='normal';
  el.style.maxWidth='92vw';
  el.style.fontSize='11px';
  el.textContent=msg;
  el.classList.add('show');
  clearTimeout(window._toastTimer);
  window._toastTimer=setTimeout(()=>el.classList.remove('show'),dur);
}

function updateHeaderStatus(){
  const dot=document.getElementById('header-status-dot');
  if(!dot)return;
  const tickers=watchlist.slice(0,5);
  let allFresh=true,anyData=false;
  const now=Date.now();
  tickers.forEach(t=>{
    const snap=S.get('snap_'+t);
    if(snap?.ts){
      anyData=true;
      try{
        let ageMins;
        if(snap.tsEpoch!=null){
          ageMins=(now-snap.tsEpoch)/60000;
        }else{
          const snapD=new Date(snap.ts.replace(/ PT$| UTC$| local$/,'').trim());
          if(isNaN(snapD.getTime()))return;
          ageMins=(now-snapD.getTime())/60000;
        }
        if(ageMins>30)allFresh=false;
      }catch{}
    }
  });
  if(!anyData){dot.style.background='#555870';dot.title='No data cached';}
  else if(allFresh){dot.style.background='#00d4aa';dot.title='Data is fresh';}
  else{dot.style.background='#ff9800';dot.title='Some data is stale -- refresh recommended';}
  const lts=S.get('last_full_refresh_ts');
  const ltsEpoch=S.get('last_full_refresh_ts_epoch');
  const lbl=document.getElementById('last-full-refresh-label');
  if(lbl&&lts){const age=relAge(lts,ltsEpoch);lbl.textContent='Last full refresh attempt: '+lts+(age?' ('+age+')':'');}
}

function _explainHeaderStatus(){
  const dot=document.getElementById('header-status-dot');
  const current=dot?.title||'Data freshness';
  toast('Data freshness indicator -- checks whether your first 5 watchlist tickers were refreshed within the last 30 minutes. Green = fresh, amber = some data stale (refresh recommended), gray = nothing cached yet. Currently: '+current,6000);
}

function setTopBar(pct){
  const bar=document.getElementById('top-bar-fill');
  const wrap=document.getElementById('top-progress-bar');
  if(!bar||!wrap)return;
  if(pct===null){
    wrap.classList.remove('active');
    bar.style.width='100%';
    setTimeout(()=>{bar.style.transition='none';bar.style.width='0%';wrap.style.display='none';setTimeout(()=>{bar.style.transition='width 0.3s ease';},50);},400);
  }else{
    wrap.style.display='block';
    wrap.classList.add('active');
    bar.style.width=Math.min(pct,99)+'%';
  }
}

function setRefreshSpinner(active){
  const dot=document.getElementById('header-status-dot');
  if(!dot)return;
  if(active){
    dot.style.background='#4fc3f7';
    dot.style.animation='pulse 1s infinite';
    dot.title='Refreshing...';
    setTopBar(2);
  }else{
    dot.style.animation='';
    setTopBar(null);
    updateHeaderStatus();
  }
}

function refreshTsChipAges(){
  const STALE_MINS=15;
  document.querySelectorAll('.ts-chip').forEach(chip=>{
    const isoAttr=chip.getAttribute('data-ts-iso');
    const displayTs=chip.getAttribute('data-ts-display')||'';
    const epochAttr=chip.getAttribute('data-ts-epoch');
    const epoch=epochAttr!=null&&epochAttr!==''?Number(epochAttr):null;
    let ageMins=Infinity;
    if(epoch!=null&&!isNaN(epoch)){
      ageMins=(Date.now()-epoch)/60000;
    }else if(isoAttr){
      try{ageMins=(Date.now()-new Date(isoAttr).getTime())/60000;}catch{}
    }else{
      try{
        const text=chip.textContent||'';
        const match=text.match(/^(?:live|cached)\s+(.+?)(?:\s+\(.*\))?$/);
        if(match){
          const clean=match[1].trim().replace(/ PT$| UTC$| local$/,'');
          const d=new Date(clean);
          if(!isNaN(d.getTime()))ageMins=(Date.now()-d.getTime())/60000;
        }
      }catch{}
    }
    const shouldBeStale=ageMins>STALE_MINS;
    if(shouldBeStale){chip.classList.remove('live');chip.classList.add('stale');}
    const tsStr=displayTs||'';
    const age=relAge(tsStr,epoch!=null&&!isNaN(epoch)?epoch:undefined);
    const prefix=chip.classList.contains('live')?'live':'cached';
    chip.textContent=`${prefix} ${tsStr||'unknown'}${age?' ('+age+')':''}`;
  });
}

// Per-session scroll position memory -- in-memory only, never persisted or exported
const _tabScrollPos = {};
let _activeTabName = 'dashboard'; // tracks which tab is currently shown
let _lastTickerTabTicker = '';    // tracks which ticker was last shown on ticker tab

// ── Context bar: the ticker in effect, pinned inside the sticky header ───────
// Lives INSIDE #sticky-chrome (under the tabs), so the header's height --
// VIX badge, wrapped market banner, font-size zoom -- is handled by layout and
// the bar can never slide behind it. The Ticker and Options tabs share one
// currentTicker, so one bar serves both.
const CONTEXT_BAR_TABS=['ticker','options'];
// While the regular session is open, a price older than this is flagged.
const CONTEXT_BAR_INTRADAY_STALE_MS=30*60*1000;

// New York wall-clock parts for an instant.
function _etPartsAt(ms){
  const fmt=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false});
  const p=fmt.formatToParts(new Date(ms));
  const g=t=>parseInt(p.find(x=>x.type===t).value,10);
  let h=g('hour');if(h===24)h=0;
  return{y:g('year'),mo:g('month'),d:g('day'),h,mi:g('minute')};
}

// Epoch ms of a New York wall-clock time on a calendar date. The UTC offset is
// read at a nearby instant, so EST and EDT both come out right.
function _etWallToEpoch(y,mo,d,h,mi){
  const asUtc=Date.UTC(y,mo-1,d,h,mi);
  const probeMs=asUtc+5*3600000;
  const pr=_etPartsAt(probeMs);
  const offset=Date.UTC(pr.y,pr.mo-1,pr.d,pr.h,pr.mi)-probeMs; // ET wall minus UTC (negative)
  return asUtc-offset;
}

// Most recent regular-session close (4:00pm ET, 1:00pm on early-close days)
// at or before nowMs. Walks back over weekends and NYSE holidays.
function _lastCompletedCloseEpoch(nowMs){
  const t=_etPartsAt(nowMs);
  for(let back=0;back<=14;back++){
    const cal=new Date(Date.UTC(t.y,t.mo-1,t.d-back,17,0)); // 17:00 UTC is midday in New York on that date, in any DST state
    const dow=cal.getUTCDay();
    if(dow===0||dow===6)continue;
    if(isNYSEHoliday(cal))continue;
    const closeMins=_getSessionCloseMins(cal);
    const ep=_etWallToEpoch(cal.getUTCFullYear(),cal.getUTCMonth()+1,cal.getUTCDate(),Math.floor(closeMins/60),closeMins%60);
    if(ep<=nowMs)return ep;
  }
  return null;
}

// True while the regular session is open (9:30am to the day's close, ET).
function _isRegularSessionAt(nowMs){
  const t=_etPartsAt(nowMs);
  const cal=new Date(Date.UTC(t.y,t.mo-1,t.d,17,0));
  const dow=cal.getUTCDay();
  if(dow===0||dow===6||isNYSEHoliday(cal))return false;
  const mins=t.h*60+t.mi;
  return mins>=570&&mins<_getSessionCloseMins(cal);
}

// Pre-market: a trading day, 4:00am to 9:30am ET.
function _isPremarketAt(nowMs){
  const t=_etPartsAt(nowMs);
  const cal=new Date(Date.UTC(t.y,t.mo-1,t.d,17,0));
  const dow=cal.getUTCDay();
  if(dow===0||dow===6||isNYSEHoliday(cal))return false;
  const mins=t.h*60+t.mi;
  return mins>=240&&mins<570;
}
// Epoch ms of 4:00am ET on the calendar date of nowMs.
function _premarketStartEpoch(nowMs){
  const t=_etPartsAt(nowMs);
  return _etWallToEpoch(t.y,t.mo,t.d,4,0);
}

// Epoch ms of the 9:30am ET open of the most recent trading day whose open has
// already happened (weekends and NYSE holidays skipped). Before Monday's open
// that is Friday's open; from Monday 9:30am it is Monday's.
function _lastSessionStartEpoch(nowMs){
  const t=_etPartsAt(nowMs);
  for(let back=0;back<=14;back++){
    const cal=new Date(Date.UTC(t.y,t.mo-1,t.d-back,17,0));
    const dow=cal.getUTCDay();
    if(dow===0||dow===6||isNYSEHoliday(cal))continue;
    const ep=_etWallToEpoch(cal.getUTCFullYear(),cal.getUTCMonth()+1,cal.getUTCDate(),9,30);
    if(ep<=nowMs)return ep;
  }
  return null;
}

// Is an intraday_<ticker> cache from the latest session that has started? The
// sparkline has no other way to know it is not drawing an old day as if it were
// today. The last real bar's time is used (a trailing null bar is skipped); a
// cache without timestamps falls back to its fetch time; no usable time -> false.
function _intradayCacheIsCurrent(cache,nowMs){
  if(!cache)return false;
  const now=nowMs==null?Date.now():nowMs;
  let lastBar=null;
  if(Array.isArray(cache.timestamps)){
    for(let i=cache.timestamps.length-1;i>=0;i--){
      const raw=cache.timestamps[i];
      let ms=raw&&typeof raw.getTime==='function'?raw.getTime():raw;
      if(typeof ms!=='number'||!isFinite(ms))continue;
      if(ms<1e10)ms*=1000; // seconds
      if(cache.closes&&cache.closes[i]==null)continue;
      lastBar=ms;break;
    }
  }
  if(lastBar==null&&typeof cache.tsEpoch==='number'&&isFinite(cache.tsEpoch))lastBar=cache.tsEpoch;
  if(lastBar==null)return false;
  const start=_lastSessionStartEpoch(now);
  return start!=null&&lastBar>=start;
}

// ── Price-cache freshness (shared rule) ──────────────────────────────────────
// While the market window is open (9:30am-5:00pm ET, weekdays) a snapshot is
// fresh for 5 minutes. Outside the window it is fresh ONLY if it was taken at
// least an hour after the last completed close -- the same one-hour buffer the
// window already uses for the official close print to settle. The old rule
// ("outside the window, any snapshot is fresh forever") kept serving a snapshot
// taken mid-week all weekend, or weeks ago.
const PRICE_CACHE_ACTIVE_TTL_MS=5*60*1000;
const PRICE_CACHE_SETTLE_MS=60*60*1000;
// Pre-market (4:00-9:30am ET): fresh only if taken today in pre-market, and for this long.
const PRICE_CACHE_PREMARKET_TTL_MS=10*60*1000;
function _isPriceCacheFresh(epoch,nowMs){
  if(typeof epoch!=='number'||!isFinite(epoch))return false;
  const now=nowMs==null?Date.now():nowMs;
  const age=now-epoch;
  if(age<0)return false; // clock skew: refetch, as before
  if(_isMarketActiveWindow(now))return age<PRICE_CACHE_ACTIVE_TTL_MS;
  // Pre-market: last evening's snapshot cannot hold today's pre-market quote, so the first look of
  // the morning refetches; later looks within the TTL use the cache.
  if(_isPremarketAt(now))return epoch>=_premarketStartEpoch(now)&&age<PRICE_CACHE_PREMARKET_TTL_MS;
  const lastClose=_lastCompletedCloseEpoch(now);
  return lastClose!=null&&epoch>=lastClose+PRICE_CACHE_SETTLE_MS;
}

// Entry point for "show this ticker from what we have" (app launch, opening the
// Ticker tab with an empty page). Restores from cache when the snapshot is
// current or we are offline; otherwise runs the full loadTicker() fetch, which
// itself falls back to the cache with the offline banner if the fetch fails.
function _openTickerFromCacheOrRefresh(t){
  if(!t)return;
  const snap=S.get('snap_'+t);
  if(!snap){restoreTickerFromCache(t);return;}
  const online=typeof navigator==='undefined'||navigator.onLine!==false;
  if(!online||_isPriceCacheFresh(snap.tsEpoch))restoreTickerFromCache(t);
  else loadTicker();
}

// Same wording and thresholds as relAge(), but against a given "now".
function _ageTextAt(epoch,nowMs){
  const diff=(nowMs-epoch)/1000;
  if(diff<60)return'just now';
  if(diff<3600)return Math.round(diff/60)+'m ago';
  if(diff<86400)return Math.round(diff/3600)+'h ago';
  return Math.round(diff/86400)+'d ago';
}

// Age tag for a price snapshot, or null when the price is current enough:
//  1. 'session'  -- the snapshot predates the last completed session close, so
//     at least one session has happened since (a Friday close viewed on Monday
//     before the open is NOT flagged: nothing has traded since);
//  2. 'intraday' -- the session is open and the snapshot is over 30 minutes old.
function _priceAgeTag(snap,nowMs){
  if(!snap)return null;
  const ep=_recEpoch(snap);
  if(ep==null)return null;
  const now=nowMs==null?Date.now():nowMs;
  const lastClose=_lastCompletedCloseEpoch(now);
  const behind=lastClose!=null&&ep<lastClose;
  const intraday=!behind&&_isRegularSessionAt(now)&&(now-ep)>CONTEXT_BAR_INTRADAY_STALE_MS;
  if(!behind&&!intraday)return null;
  return{kind:behind?'session':'intraday',text:_ageTextAt(ep,now)};
}

// ── Extended-hours price (pre-market / after-hours) ──────────────────────────
// What, if anything, to show beside the regular price, decided by SESSION and by
// when the extended price was actually observed (snap.postMarketAsOf), not by the
// bare clock:
//  - regular session: nothing;
//  - pre-market (4:00-9:30am ET): only a pre-market quote observed today at or
//    after 4:00am. Yesterday's after-hours price is never shown after 4:00am, so
//    until the first pre-market print there is nothing to show;
//  - after the close, overnight, weekends, holidays: only an after-hours quote
//    observed after the most recent completed close, and never a pre-market one
//    (a stale morning pre-market price must not resurface in the evening).
// Returns {kind:'pre'|'post',label,price,change,pct,state} or null.
function _extendedHoursLine(snap,nowMs){
  if(!snap)return null;
  const price=snap.postMarketPrice;
  if(typeof price!=='number'||!isFinite(price)||price<=0||price===snap.price)return null;
  const now=nowMs==null?Date.now():nowMs;
  if(_isRegularSessionAt(now))return null;
  const asOf=(typeof snap.postMarketAsOf==='number'&&isFinite(snap.postMarketAsOf))?snap.postMarketAsOf:(typeof snap.tsEpoch==='number'&&isFinite(snap.tsEpoch)?snap.tsEpoch:null);
  if(asOf==null)return null;
  const isPre=snap.marketState==='PRE';
  let kind;
  if(_isPremarketAt(now)){
    if(!isPre||asOf<_premarketStartEpoch(now))return null;
    kind='pre';
  }else{
    if(isPre)return null;
    const lastClose=_lastCompletedCloseEpoch(now);
    if(lastClose==null||asOf<lastClose)return null;
    kind='post';
  }
  return{kind,label:kind==='pre'?'Pre-market':'After-hours',price,change:snap.postMarketChange??null,pct:snap.postMarketChangePct??null,state:snap.marketState||'extended'};
}

// The Ticker card's extended-hours line (markup unchanged from the old inline version).
function _extendedHoursHtml(snap,nowMs){
  const x=_extendedHoursLine(snap,nowMs);
  if(!x)return'';
  const chg=x.change;
  const changeHtml=chg?` <span style="font-size:11px">${chg>=0?'+':''}${chg.toFixed(2)} (${chg>=0?'+':''}${x.pct!=null?Number(x.pct).toFixed(2):'0.00'}%)</span>`:'';
  return`<div style="font-family:var(--mono);font-size:12px;color:${x.price>snap.price?'var(--green)':'var(--red)'};margin-bottom:8px">${x.label}: $${x.price.toFixed(2)}${changeHtml} <span style="font-size:10px;color:var(--text3)">(${x.state})</span></div>`;
}

// Shows/hides and fills the bar. Visible on the Ticker and Options tabs when a
// ticker is in effect. `snapOverride` is the Ticker render's own snap, so it
// never depends on cache-write order; elsewhere the cached snapshot is used.
function _renderContextBar(snapOverride){
  const bar=document.getElementById('context-bar');
  if(!bar)return;
  const t=currentTicker;
  if(!CONTEXT_BAR_TABS.includes(_activeTabName)||!t){bar.style.display='none';return;}
  const snap=(snapOverride&&snapOverride.ticker===t)?snapOverride:S.get('snap_'+t);
  const symEl=document.getElementById('context-bar-symbol');
  const priceEl=document.getElementById('context-bar-price');
  if(symEl&&symEl.textContent!==t)symEl.textContent=t;
  let html='';
  if(snap&&typeof snap.price==='number'&&isFinite(snap.price)){
    const chg=snap.change||0,pct=snap.changePct||0;
    const col=chg>=0?'var(--green)':'var(--red)',sign=chg>=0?'+':'';
    const ext=_extendedHoursLine(snap);
    if(ext){
      // Compact form so both fit the slim bar: percent only, then the extended quote.
      const ep=(ext.pct!=null&&isFinite(Number(ext.pct)))?Number(ext.pct):(ext.price/snap.price-1)*100;
      const ecol=ext.price>snap.price?'var(--green)':'var(--red)';
      html='$'+snap.price.toFixed(2)+' <span style="color:'+col+'">'+sign+pct.toFixed(2)+'%</span> <span style="color:var(--text3)">&middot;</span> <span style="color:'+ecol+'" title="'+ext.label+' quote">'+(ext.kind==='pre'?'PM':'AH')+' $'+ext.price.toFixed(2)+' '+(ep>=0?'+':'')+ep.toFixed(2)+'%</span>';
    }else{
      html='$'+snap.price.toFixed(2)+' <span style="color:'+col+'">'+sign+chg.toFixed(2)+' ('+sign+pct.toFixed(2)+'%)</span>';
    }
    const tag=_priceAgeTag(snap);
    if(tag){
      const why=tag.kind==='session'?'This price predates the last market close':'The market is open and this price is over 30 minutes old';
      html+=' <span style="color:var(--warn)" title="'+why+'">'+tag.text+'</span>';
    }
  }
  if(priceEl&&priceEl.innerHTML!==html)priceEl.innerHTML=html;
  bar.style.display='flex';
}

function showTab(name){
  // Save scroll position of the tab we're leaving
  _tabScrollPos[_activeTabName] = window.scrollY;
  // Reset watchlist note expansions when leaving the watchlist tab
  if(_activeTabName==='watchlist'&&typeof _resetNoteExpansions==='function') _resetNoteExpansions();

  document.querySelectorAll('.tab-panel').forEach(p=>p.classList.remove('active'));
  document.querySelectorAll('.nav-tab').forEach(t=>t.classList.remove('active'));
  document.getElementById('tab-'+name).classList.add('active');
  const tabs=['dashboard','watchlist','ticker','options','income','vix','earnings','etf','market','guide'];
  document.querySelectorAll('.nav-tab')[tabs.indexOf(name)].classList.add('active');
  _activeTabName = name;
  // Before the scroll restore below, so the header height is final when we scroll.
  _renderContextBar();

  // Show income account bar only when income tab is active

  refreshTsChipAges();
  if(name==='watchlist')renderWatchlist();
  if(name==='ticker'&&currentTicker){
    document.getElementById('ticker-select').value=currentTicker;
    const c=document.getElementById('ticker-content');
    if(!c||c.querySelector('.empty')){
      // Ticker changed since last visit -- reset scroll
      if(currentTicker!==_lastTickerTabTicker) _tabScrollPos['ticker']=0;
      _lastTickerTabTicker=currentTicker;
      _openTickerFromCacheOrRefresh(currentTicker);
    }
  }
  if(name==='options'&&currentTicker){
    document.getElementById('options-ticker-select').value=currentTicker;
    if(currentTicker!==lastOptionsTickerLoaded){
      // Ticker changed -- reset scroll and load fresh
      _tabScrollPos['options']=0;
      loadOptionsForTicker();
    }else{restoreOIChartFromCache();_syncOptionsFreshness();}
  }
  if(name==='vix'){const vc=document.getElementById('vix-content');if(!vc||vc.querySelector('.empty'))restoreVIXFromCache();}
  if(name==='earnings'){const ec=document.getElementById('earnings-content');if(!ec||ec.querySelector('.empty'))renderCurrentEarningsView();}
  if(name==='dashboard'){_syncDashboardViewModeUI();}
  if(name==='etf'){const etc=document.getElementById('etf-content');if(!etc||etc.querySelector('.empty'))restoreETFFromCache();restoreSandboxFromCache();}
  if(name==='market'){const mc=document.getElementById('market-content');if(!mc||mc.querySelector('.empty'))restoreMarketFromCache();}
  if(name==='income'){restoreIncomeFromCache();}

  // Restore scroll position for this tab (0 if never visited or reset)
  window.scrollTo(0, _tabScrollPos[name] || 0);
}
