// Income Engine -- helpers.js
// Utility functions: date/time, math, formatting, display helpers.
// Globals used: tzPref, S, watchlist, WORKER_URL, vixThreshold
// Dependencies: storage.js (S)

// Escapes text pulled from a remote/cached source (news headlines, summaries,
// sources) before it's interpolated into an HTML template string. Every news
// item comes from an external API response that gets cached locally and
// replayed on every later view -- without this, a crafted or corrupted
// headline becomes stored, repeatedly-executed HTML. Covers the five
// characters that matter inside HTML text/attribute context; String(x) so a
// non-string (null/number) never throws.
function _escHtml(s){
  return String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}
// Central ticker validator -- every place a ticker string can enter the
// app from outside (the watchlist add field, the default-watchlist
// settings field, and anywhere else a raw string might end up as a
// ticker) should go through this rather than just trim+uppercase. A
// ticker with quotes or HTML in it can break markup, inject an
// attribute, or corrupt a storage key, since ticker strings get
// interpolated into option elements, inline onclick handlers, storage
// keys, and proxy request URLs in various places throughout this app.
// Allows the Yahoo symbol shapes actually used here: plain equities
// (AAPL), tickers with a hyphen (BRK-B) or dot (BF.B), and caret-prefixed
// indices (^GSPC, ^VIX). Returns null for anything that doesn't match --
// callers should treat that as "not a valid ticker," not silently
// truncate or strip characters, since silently mutating input the person
// typed is its own kind of confusing.
// Validates that a YYYY-MM-DD string is a REAL calendar date, not just
// shaped like one. Deliberately not `!isNaN(new Date(str).getTime())` --
// JS's Date parsing is lenient about day overflow (2026-02-30 silently
// parses as 2026-03-02 rather than being rejected), which would let an
// impossible date slip through undetected. Same logic as the Cloudflare
// Worker's own _isValidISODate (cloudflare-proxy/worker.js) -- duplicated
// rather than shared, since the Worker runs in a completely separate
// runtime with no access to this app's own JS files.
function _isValidISODate(str){
  const m=/^(\d{4})-(\d{2})-(\d{2})$/.exec(str);
  if(!m)return false;
  const y=+m[1],mo=+m[2],d=+m[3];
  if(mo<1||mo>12)return false;
  const daysInMonth=new Date(Date.UTC(y,mo,0)).getUTCDate();
  return d>=1&&d<=daysInMonth;
}

// Validates a numeric input against a finite range, with a safe fallback
// for anything that doesn't qualify -- NaN, Infinity/-Infinity, or a
// value outside [min,max]. parseFloat()/Number() alone don't catch
// Infinity (parseFloat('Infinity') is a real, finite-looking number to
// naive `||fallback` truthiness checks, since Infinity is truthy), and
// HTML's own min/max attributes only constrain normal UI interaction --
// they don't protect a value that arrives another way (a restored
// backup, a manually-edited field). Use this at any point a number is
// actually being SAVED or APPLIED, not just displayed.
function finiteNumber(value,{min=-Infinity,max=Infinity,fallback=null}={}){
  const n=Number(value);
  return Number.isFinite(n)&&n>=min&&n<=max?n:fallback;
}

function normalizeTicker(value){
  const t=String(value==null?'':value).trim().toUpperCase();
  return/^[A-Z0-9^.-]{1,15}$/.test(t)?t:null;
}
// A remote URL used as an href -- only http:/https: pass through (escaped);
// anything else (javascript:, data:, a malformed string) is rejected so a
// crafted news item can't turn a link into script execution. Returns null on
// reject; callers render plain (non-linked) text in that case.
function _safeHref(u){
  try{
    const p=new URL(String(u));
    return(p.protocol==='http:'||p.protocol==='https:')?_escHtml(p.href):null;
  }catch{return null;}
}

// Shared by _computeRSIBacktestForTicker and _computeRSIBacktestAggregate --
// previously defined identically (as a closure over a local `closes`) in
// both places. Takes closes explicitly so both call sites can share it.
function fwdReturn(closes,closeIdx,n){
  const from=closes[closeIdx],to=closes[closeIdx+n];
  if(from==null||to==null||from<=0)return null;
  return(to-from)/from*100;
}

function applyFontSize(size){
  // All font sizes in this app are hardcoded in px (in app.css and inline
  // styles), so changing the root font-size has no effect on them.
  // Instead we scale the entire #app container using CSS zoom, which is
  // a WebKit original and is fully supported on iOS Safari.  zoom scales
  // EVERYTHING uniformly -- text, borders, padding, charts -- with no
  // changes required to any px values anywhere in the codebase.
  //
  // Base size is 19 (the default option).  Zoom = selected / 19.
  // Examples: 15px -> 0.789, 19px -> 1.000, 26px -> 1.368, 36px -> 1.895
  const BASE=19;
  const zoom=parseFloat(size)/BASE;
  const app=document.getElementById('app');
  if(app){
    app.style.transform='';
    app.style.width='';
    app.style.zoom=zoom;
    app.style.transformOrigin='top left';
    // Update nav/acct-bar positioning when zoom changes
    if(typeof _updateHeaderTop==='function') _updateHeaderTop();
  }
  // Keep the CSS variable updated for any code that reads it.
  document.documentElement.style.setProperty('--base-font',size+'px');
}

function nowInTZ(){
  const opts={timeZone:tzPref==='PT'?'America/Los_Angeles':tzPref==='UTC'?'UTC':Intl.DateTimeFormat().resolvedOptions().timeZone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false};
  const s=new Date().toLocaleString('en-US',opts);
  const tzLabel=tzPref==='PT'?'PT':tzPref==='UTC'?'UTC':'local';
  return s+' '+tzLabel;
}

function nowPT(){return nowInTZ();}

// Returns today's date as 'YYYY-MM-DD' in the user's configured display
// timezone (tzPref) -- for user-facing labels like "Today"/"Yesterday"/"3
// days ago". Deliberately different from _todayET(): that one is for
// correctness-critical comparisons tied to when market events actually
// happen (market close, BMO/AMC timing), while this one reflects what the
// user themselves would call "today" on their own clock. A label should
// never read "Yesterday" for something that, on the user's own chosen
// timezone, is still today.
function _todayLocal(){
  const tz=tzPref==='PT'?'America/Los_Angeles':tzPref==='UTC'?'UTC':Intl.DateTimeFormat().resolvedOptions().timeZone;
  return new Intl.DateTimeFormat('en-CA',{timeZone:tz,year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
}

function daysUntilDate(dateStr){
  if(!dateStr)return null;
  try{
    const todayStr=_todayLocal();
    if(dateStr===todayStr)return 0;
    const d1=new Date(todayStr+'T12:00:00Z');
    const d2=new Date(dateStr+'T12:00:00Z');
    return Math.round((d2-d1)/86400000);
  }catch{return null;}
}

function ordinal(n){
  const abs=Math.abs(Math.round(n));
  const mod100=abs%100;
  const mod10=abs%10;
  if(mod100>=11&&mod100<=13)return abs+'th';
  if(mod10===1)return abs+'st';
  if(mod10===2)return abs+'nd';
  if(mod10===3)return abs+'rd';
  return abs+'th';
}

// Computes a human-readable "X ago" label. Prefers `epoch` (a numeric
// Date.now()-style timestamp) when provided -- plain subtraction, no
// timezone ambiguity at all. Falls back to re-parsing the display string
// when no epoch is available (for cache objects not yet migrated to carry
// one), preserving existing behavior for those rather than breaking them.
// The string-reparse fallback has a known limitation: it silently uses
// whatever timezone the device currently considers "local" at the moment of
// parsing, which can diverge from what was used when the string was
// originally written (e.g. if the device's timezone changed since, such as
// during travel). Passing epoch avoids that limitation entirely.
function relAge(tsStr,epoch){
  if(epoch!=null){
    try{
      const diff=(Date.now()-epoch)/1000;
      if(diff<60)return'just now';
      if(diff<3600)return Math.round(diff/60)+'m ago';
      if(diff<86400)return Math.round(diff/3600)+'h ago';
      return Math.round(diff/86400)+'d ago';
    }catch{return'';}
  }
  if(!tsStr)return'';
  try{
    const clean=tsStr.replace(/ PT$| UTC$| local$/,'').trim();
    const d=new Date(clean);
    if(isNaN(d.getTime()))return'';
    const diff=(Date.now()-d.getTime())/1000;
    if(diff<60)return'just now';
    if(diff<3600)return Math.round(diff/60)+'m ago';
    if(diff<86400)return Math.round(diff/3600)+'h ago';
    return Math.round(diff/86400)+'d ago';
  }catch{return'';}
}

// Epoch-ms of a cache record's write time -- THE way freshness/age logic
// should read a record's timestamp. Prefers tsEpoch (an absolute instant, so
// immune to display-timezone preference, device timezone, travel and DST).
// Falls back to parsing the display string `ts` only for legacy records
// written before tsEpoch existed; that parse reads the wall-clock text in the
// DEVICE's timezone, so it can be off by the tz difference for such records
// (they age out on their own as they're rewritten). Accepts a record object,
// a bare ts string, or null. Returns null when the time is unknown or
// unparseable -- callers decide what "unknown" means for them.
function _recEpoch(rec){
  if(rec==null)return null;
  if(typeof rec==='object'&&typeof rec.tsEpoch==='number'&&isFinite(rec.tsEpoch))return rec.tsEpoch;
  const ts=typeof rec==='string'?rec:(typeof rec==='object'?rec.ts:null);
  if(typeof ts!=='string'||!ts)return null;
  const t=new Date(ts.replace(/ PT$| UTC$| local$/,'').trim()).getTime();
  return isNaN(t)?null:t;
}
// Age in hours, or Infinity when unknown/unparseable -- the safe direction
// for "is this stale enough to refetch?" gates (unknown age => refetch).
function _recAgeHrs(rec){
  const e=_recEpoch(rec);
  return e==null?Infinity:(Date.now()-e)/3600000;
}

function tsChip(ts,isLive,epoch){
  const cls=isLive?'live':'stale';
  const age=relAge(ts,epoch);
  const ageStr=age?` (${age})`:'';
  const isoTs=new Date().toISOString();
  const epochAttr=epoch!=null?` data-ts-epoch="${epoch}"`:'';
  return `<div class="ts-chip ${cls}" data-ts-iso="${isoTs}" data-ts-display="${ts||''}"${epochAttr}>${isLive?'live':'cached'} ${ts||'unknown'}${ageStr}</div>`;
}

function relTime(ts){
  try{const d=new Date(typeof ts==='number'?ts*1000:ts);const diff=(Date.now()-d)/1000;if(diff<3600)return Math.round(diff/60)+'m ago';if(diff<86400)return Math.round(diff/3600)+'h ago';return Math.round(diff/86400)+'d ago';}catch{return String(ts);}
}

function fmtDate(d){return d.toISOString().split('T')[0];}

function addDays(d,n){const r=new Date(d);r.setDate(r.getDate()+n);return r;}
// Returns true if we're within market hours through 1 hour after close
// (9:30am ET open through 5:00pm ET, since market closes 4:00pm ET; through
// 2:00pm ET on the 1:00pm early-close days).
// Used to decide cache-freshness TTLs: a short TTL during this window since
// prices are actively moving, unlimited (always serve cache) outside it --
// after-hours/weekend data doesn't change, and the 1hr buffer past close
// gives Yahoo's official close print time to settle. Shared by ticker.js
// (per-ticker snap freshness) and market.js (market tab price/yield/futures
// freshness) -- news freshness is intentionally NOT gated by this, since news
// can break at any hour regardless of whether the market itself is open.
function _isMarketActiveWindow(nowMs){
  try{
    const now=nowMs==null?new Date():new Date(nowMs); // optional instant, so callers and tests can ask about any time
    const etFmt=new Intl.DateTimeFormat('en-US',{
      timeZone:'America/New_York',
      weekday:'short',hour:'numeric',minute:'numeric',hour12:false
    });
    const parts=etFmt.formatToParts(now);
    const etWeekday=parts.find(p=>p.type==='weekday').value; // 'Mon'..'Sun'
    if(etWeekday==='Sat'||etWeekday==='Sun')return false; // weekends always outside active window
    const etHour=parseInt(parts.find(p=>p.type==='hour').value);
    const etMin=parseInt(parts.find(p=>p.type==='minute').value);
    const etMins=etHour*60+etMin;
    const openMins=9*60+30;  // 9:30am ET
    // 1 hour past the day's real close: 5:00pm ET normally, 2:00pm ET on early-close days.
    const closeBufferMins=(typeof _getSessionCloseMins==='function'?_getSessionCloseMins(now):960)+60;
    return etMins>=openMins&&etMins<closeBufferMins;
  }catch{return true;} // default to live-fetch behavior on error
}

// Builds earnings_hist_<ticker> -- the data that drives the ticker page's
// earnings-event chart markers ("gap-estimated"/"auto-confirmed"/"time-estimated").
// Two independent parts:
//
// Part 1: backward-steps from the next known confirmed earnings date in
// ~91-day increments to estimate each of the last 8 quarters, refining each
// estimate via the largest nearby price gap, and upgrading to the confirmed
// cache's real date wherever one matches. Requires both hist2y and a known
// next-earnings anchor, since it needs somewhere to start counting back from.
//
// Part 2: backfills any earnings_confirmed_ entry from roughly the last 100
// days that isn't already represented by Part 1's results, regardless of
// whether Part 1 ran at all. This exists because Part 1's anchor requirement
// meant a just-happened, already-confirmed earnings event couldn't appear
// until Finnhub had posted the *next* quarter's date -- sometimes days or
// weeks later -- even though the just-happened event's real date was already
// sitting correctly in earnings_confirmed_ the whole time.
//
// Called identically from ticker.js (per-ticker view/refresh) and
// prefetch.js (watchlist loop) -- previously these carried two independent,
// near-duplicate copies of Part 1's logic, and prefetch.js's copy was
// missing the confirmed-cache checks entirely, meaning frequent Prefetch All
// runs could silently overwrite a correctly-resolved entry with a weaker one.
function _buildEarningsHistory(ticker){
  const t=ticker;
  try{
    const h2raw=S.get('hist2y_'+t);
    const snap=S.get('snap_'+t);
    const nextEarnings=snap?.earningsDate||null;
    const today=_todayET();
    const confirmed=(S.get('earnings_confirmed_'+t)||[]).filter(c=>_isVerifiedEarningsDate(t,c.date));
    let results=[];

    // ── Part 1: backward-stepping + gap refinement ──────────────────────────
    if(h2raw?.closes?.length>=60&&nextEarnings){
      const closes=h2raw.closes;
      const timestamps=h2raw.timestamps;
      const closeDates=timestamps.map(ts=>new Date(ts*1000).toISOString().split('T')[0]);

      // Build gap map: date -> {gapPct, direction}
      const gapMap={};
      for(let gi=1;gi<closes.length;gi++){
        const prev=closes[gi-1],curr=closes[gi];
        if(!prev||!curr)continue;
        const gapPct=Math.abs((curr-prev)/prev*100);
        if(gapPct>=2){
          const d=closeDates[gi];
          if(!gapMap[d]||gapPct>gapMap[d].gapPct)
            gapMap[d]={gapPct,direction:curr>prev?'up':'down',idx:gi};
        }
      }

      let anchor=new Date(nextEarnings+'T12:00:00Z');
      for(let q=0;q<8;q++){
        anchor=new Date(anchor.getTime()-91*86400000);
        const est=anchor.toISOString().split('T')[0];
        if(est>=today)continue; // skip if still in future

        const estIdx=closeDates.reduce((best,d,i)=>
          Math.abs(new Date(d)-new Date(est))<Math.abs(new Date(closeDates[best])-new Date(est))?i:best,0);

        const winStart=Math.max(1,estIdx-10);
        const winEnd=Math.min(closeDates.length-1,estIdx+10);
        let bestGap=null;
        for(let wi=winStart;wi<=winEnd;wi++){
          const wd=closeDates[wi];
          if(gapMap[wd]&&(!bestGap||gapMap[wd].gapPct>bestGap.gapPct)){
            bestGap={date:wd,...gapMap[wd]};
          }
        }

        // Priority 1: check confirmed cache for a real date within ±25 days of estimate
        const _confCacheSlot=confirmed.find(c=>Math.abs(new Date(c.date)-new Date(est))<26*86400000);

        if(_confCacheSlot){
          results.push({date:_confCacheSlot.date,hour:_confCacheSlot.hour||null,gapPct:null,direction:null,source:'auto-confirmed'});
        }else if(bestGap&&bestGap.gapPct>=3){
          results.push({date:bestGap.date,hour:null,gapPct:bestGap.gapPct,direction:bestGap.direction,source:'gap-estimated'});
        }else{
          const fallbackDate=closeDates[estIdx];
          if(fallbackDate&&fallbackDate<today){
            results.push({date:fallbackDate,hour:null,gapPct:null,direction:null,source:'time-estimated'});
          }
        }
      }

      // Apply confirmed cache corrections to backward-stepped estimates
      // (priority 2 -- above gap estimate, below manual override)
      results.forEach(entry=>{
        if(entry.override)return; // manual override takes absolute precedence
        const _cmatch=confirmed.find(c=>Math.abs(new Date(c.date)-new Date(entry.date))<26*86400000);
        if(_cmatch){
          entry.date=_cmatch.date;
          entry.hour=_cmatch.hour||null;
          entry.source='auto-confirmed';
        }
      });
    }

    // ── Part 2: direct backfill from confirmed cache (no anchor required) ───
    const backfillCutoff=new Date();backfillCutoff.setDate(backfillCutoff.getDate()-100);
    confirmed.forEach(c=>{
      if(!c.date||!(c.date<today))return; // only already-passed dates
      const cDate=new Date(c.date);
      if(cDate<backfillCutoff)return;
      const already=results.find(r=>Math.abs(new Date(r.date)-cDate)<26*86400000);
      if(!already){
        results.push({date:c.date,hour:c.hour||null,gapPct:null,direction:null,source:'auto-confirmed'});
      }
    });

    const sorted=results
      .filter((r,i,a)=>a.findIndex(x=>x.date===r.date)===i) // dedupe
      .sort((a,b)=>a.date.localeCompare(b.date));

    const _existing=S.get('earnings_hist_'+t);
    const _existingData=(_existing?.data||[]).filter(e=>e.override||_isVerifiedEarningsDate(t,e.date)||e.source!=='auto-confirmed');
    if(sorted.length||_existingData.some(e=>e.override)){
      // Preserve any existing manual overrides before overwriting. Each old
      // override can only match one fresh entry (fixes a real bug: two
      // fresh estimates landing within 26 days of each other could
      // previously both claim the same override). Any override that finds
      // no matching fresh entry in THIS rebuild is reinserted as its own
      // standalone entry rather than silently dropped -- this happened for
      // real: if the earnings-calendar anchor fetch fails or returns empty
      // (e.g. during an upstream API outage), Part 1 doesn't run at all and
      // only Part 2's narrow ~100-day backfill populates the array, leaving
      // nothing for an older override to attach to.
      const _usedOldIdx=new Set();
      sorted.forEach(entry=>{
        const oldIdx=_existingData.findIndex((old,i)=>!_usedOldIdx.has(i)&&old.override&&Math.abs(new Date(old.override.date)-new Date(entry.date))<26*86400000);
        if(oldIdx>=0){entry.override=_existingData[oldIdx].override;_usedOldIdx.add(oldIdx);}
      });
      _existingData.forEach((old,i)=>{
        if(!old.override||_usedOldIdx.has(i))return;
        sorted.push({date:old.override.date,hour:old.override.hour,gapPct:null,direction:null,source:'manual-override',override:old.override});
      });
      sorted.sort((a,b)=>a.date.localeCompare(b.date));
      S.set('earnings_hist_'+t,{data:sorted,ts:nowPT(),tsEpoch:Date.now()});
    }
  }catch{}
}

// Decides which after-hours (pre/post-market) fields a fresh snap should
// use. Yahoo's own extended-hours quote data typically stops being
// populated once the after-hours session itself ends (around 8pm ET) --
// well before a US evening user might next refresh -- so a live fetch late
// at night would otherwise silently erase a still-relevant after-hours
// price the moment Yahoo stops reporting it. This carries the previous
// snap's after-hours fields forward through the overnight closed period
// (matching how the iPhone Stocks app keeps showing it), but correctly
// clears them once a new trading session has genuinely started (PRE or
// REGULAR), since an old after-hours price from yesterday would be
// misleading once new trading has resumed. Shared by all three refresh
// paths (loadTicker, refreshSingleTicker, prefetch.js).
function _resolvePostMarketFields(freshQuote,prevSnap){
  const freshState=freshQuote?.marketState||null;
  if(freshQuote?.postMarketPrice!=null){
    return{
      marketState:freshState,
      postMarketPrice:freshQuote.postMarketPrice,
      postMarketChange:freshQuote.postMarketChange||null,
      postMarketChangePct:freshQuote.postMarketChangePct||null,
      // When this price was observed: Yahoo's own print time when given (seconds or ms), else now.
      postMarketAsOf:_extTimeToMs(freshQuote.postMarketTime)??Date.now()
    };
  }
  if(freshState==='PRE'||freshState==='REGULAR'){
    return{marketState:freshState,postMarketPrice:null,postMarketChange:null,postMarketChangePct:null,postMarketAsOf:null};
  }
  if(prevSnap?.postMarketPrice!=null){
    return{
      marketState:prevSnap.marketState||freshState,
      postMarketPrice:prevSnap.postMarketPrice,
      postMarketChange:prevSnap.postMarketChange||null,
      postMarketChangePct:prevSnap.postMarketChangePct||null,
      // Keep the ORIGINAL observation time: a carried-forward price is only as fresh as when it was seen,
      // not as the refresh that carried it. (Legacy snapshots without it fall back to their fetch time.)
      postMarketAsOf:prevSnap.postMarketAsOf??prevSnap.tsEpoch??null
    };
  }
  return{marketState:freshState,postMarketPrice:null,postMarketChange:null,postMarketChangePct:null,postMarketAsOf:null};
}

// Yahoo times are epoch seconds; accept ms too. Null when unusable.
function _extTimeToMs(t){
  if(typeof t!=='number'||!isFinite(t)||t<=0)return null;
  return t<1e12?t*1000:t;
}

// The ONE writer of the intraday_<ticker> cache (the sparkline's source), shared by
// loadTicker, refreshSingleTicker and Prefetch All. Timestamps are stored as ms.
// Returns true when something was written. A response with fewer than two bars
// is not written, so a failed or empty fetch leaves the existing cache alone.
function _storeIntradayCache(t,idRes){
  if(!idRes||!Array.isArray(idRes.closes)||idRes.closes.length<2)return false;
  const ts=Array.isArray(idRes.timestamps)?idRes.timestamps.map(d=>d&&typeof d.getTime==='function'?d.getTime():d):null;
  return !!S.set('intraday_'+t,{closes:idRes.closes,timestamps:ts,ts:nowPT(),tsEpoch:Date.now()});
}

// Cached per-expiration entries for a ticker, chronological:
// [{date:'YYYY-MM-DD', entry}]. Which dates exist comes from the ticker's own
// metadata cache (options_<ticker>'s expirationDates list -- metadata only as
// of the consolidation that removed its embedded contract data, see
// slimOptionsData in api.js); only dates that actually have an
// options_exp_<ticker>_<date> entry are returned, since not every listed date
// is fetched (roughly the next 3 monthlies are). `meta` may be passed to avoid
// a second read.
function _cachedExpEntries(ticker,meta){
  if(meta===undefined)meta=S.get('options_'+ticker);
  const expDates=meta?.data?.optionChain?.result?.[0]?.expirationDates;
  const out=[];
  if(!expDates||!expDates.length)return out;
  for(const ts of [...expDates].sort((a,b)=>a-b)){
    const date=new Date(ts*1000).toISOString().split('T')[0];
    const entry=S.get('options_exp_'+ticker+'_'+date);
    if(entry)out.push({date,entry});
  }
  return out;
}

// Compatibility for options_<ticker> entries written BEFORE build 472, which
// embedded the nearest expiration's full contract data at
// optionChain.result[0].options[0]. Newer writers store metadata only, but an
// old entry can sit in storage until the next successful refresh rewrites it
// (and until then no options_exp_ entries may exist for it). _expPuts /
// _expCalls already read that shape, so the whole cached object works as an
// entry. Returns {date,entry} -- date null if the embedded chain carries no
// expirationDate -- or null when there is no usable embedded chain.
function _legacyEmbeddedExp(meta){
  const emb=meta?.data?.optionChain?.result?.[0]?.options?.[0];
  if(!emb||!((emb.puts&&emb.puts.length)||(emb.calls&&emb.calls.length)))return null;
  const date=Number.isFinite(emb.expirationDate)?new Date(emb.expirationDate*1000).toISOString().split('T')[0]:null;
  return{date,entry:meta.data};
}

// {date,entry} for the nearest expiration currently cached for this ticker
// (the very nearest LISTED date isn't always the one that's been fetched).
// Falls back to a pre-472 embedded chain (see _legacyEmbeddedExp) only when
// there are no per-expiration entries at all -- date is null there if the
// embedded chain carries no expirationDate. Returns null when neither exists.
function _nearestExpEntryDated(ticker){
  const meta=S.get('options_'+ticker);
  const list=_cachedExpEntries(ticker,meta);
  if(list.length)return list[0];
  return _legacyEmbeddedExp(meta);
}

// The options_exp_ entry (compact {puts,calls} shape) alone -- see
// _nearestExpEntryDated when the expiration date is also needed.
function _nearestExpEntry(ticker){
  return _nearestExpEntryDated(ticker)?.entry??null;
}

// Does an option expiring on expDate ('YYYY-MM-DD') span an earnings report on
// earnDate/earnHour? Options expire at the close, so an expiration strictly
// AFTER the report date always spans it; one ON the report date spans it only
// if the report comes before the close ('bmo' = before open, 'dmh' = during
// market hours). 'amc' (after close) or an unknown hour does not count -- we
// don't assume.
function _expCoversEarnings(expDate,earnDate,earnHour){
  if(typeof expDate!=='string'||typeof earnDate!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(earnDate))return false;
  if(expDate>earnDate)return true;
  return expDate===earnDate&&(earnHour==='bmo'||earnHour==='dmh');
}

// The first cached expiration that spans the given earnings report, as
// {date,entry}, or null when none does (e.g. the report is beyond the last
// cached expiration) -- callers then show nothing rather than a straddle that
// doesn't contain the earnings move. Uses a DATED pre-472 embedded chain only
// when there are no per-expiration entries at all.
function _expEntryCovering(ticker,earnDate,earnHour){
  const meta=S.get('options_'+ticker);
  let list=_cachedExpEntries(ticker,meta);
  if(!list.length){const lg=_legacyEmbeddedExp(meta);if(lg&&lg.date)list=[lg];}
  return list.find(x=>_expCoversEarnings(x.date,earnDate,earnHour))||null;
}

// 'YYYY-MM-DD' -> 'Nov 20' for display.
function _expLabel(dateStr){
  const d=new Date(dateStr+'T12:00:00Z');
  return isNaN(d.getTime())?String(dateStr):d.toLocaleDateString('en-US',{month:'short',day:'numeric',timeZone:'UTC'});
}

// At-the-money straddle from a cached per-expiration entry (see
// _nearestExpEntry). Picks the strike CLOSEST TO SPOT that has a usable quote
// on BOTH the put and the call (bid>0, ask>0, ask>=bid), so the two legs are
// always the same strike -- a true straddle -- regardless of the order Yahoo
// returned the chain in; ties go to the lower strike. Returns
// {strike, straddle, offsetPct} (straddle = put mid + call mid, $/share), or
// null when no such strike lies within maxOffsetPct of spot (callers then
// show nothing rather than a misleading number).
function _atmStraddle(entry,price,maxOffsetPct=3){
  if(!entry||!Number.isFinite(price)||price<=0)return null;
  const usable=q=>q&&Number.isFinite(q.strike)&&Number.isFinite(q.bid)&&Number.isFinite(q.ask)&&q.bid>0&&q.ask>0&&q.ask>=q.bid;
  const callAt=new Map();
  for(const c of _expCalls(entry))if(usable(c))callAt.set(c.strike,c);
  let best=null;
  for(const p of _expPuts(entry)){
    if(!usable(p))continue;
    const c=callAt.get(p.strike);
    if(!c)continue;
    const off=Math.abs(p.strike-price);
    if(best===null||off<best.off||(off===best.off&&p.strike<best.p.strike))best={p,c,off};
  }
  if(!best||best.off/price>=maxOffsetPct/100)return null;
  return{strike:best.p.strike,straddle:(best.p.bid+best.p.ask)/2+(best.c.bid+best.c.ask)/2,offsetPct:best.off/price*100};
}

// Returns today's date as 'YYYY-MM-DD' in US Eastern time -- the timezone
// actual market/earnings events are anchored to (market open/close, BMO/AMC
// timing). Used throughout the earnings pipeline in place of
// fmtDate(new Date()) (which is always UTC) for same-day/past-date
// comparisons, since UTC's calendar day rolls over hours before ET's,
// silently breaking those comparisons during evening hours in any US
// timezone west of UTC.
function _todayET(){
  return new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
}

// Given TODAY's ET wall-clock report-time boundary -- 9:30am ET (market
// open) for a bmo report, 4:00pm ET (market close) for amc -- returns the
// precise UTC epoch ms. Reuses the same live-offset-detection technique as
// _todayETStart() below. Only ever called for TODAY's own earnings event
// (see _earningsFreshnessLabel), never a past or future date, so using
// "now"'s ET offset is always correct -- no DST-crossing risk the way
// there would be for an arbitrary past date.
function _todayReportBoundaryEpoch(hour){
  if(hour!=='bmo'&&hour!=='amc')return null;
  const dateStr=_todayET();
  const offsetFmt=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',timeZoneName:'shortOffset'});
  const offsetPart=offsetFmt.formatToParts(new Date()).find(p=>p.type==='timeZoneName')?.value||'GMT-5';
  const offsetHours=parseInt(offsetPart.replace('GMT',''))||-5;
  const offsetStr=(offsetHours<=0?'-':'+')+String(Math.abs(offsetHours)).padStart(2,'0')+':00';
  const hhmm=hour==='bmo'?'09:30:00':'16:00:00';
  return new Date(dateStr+'T'+hhmm+offsetStr).getTime();
}

// Plain-fact freshness label for quoteSummary-derived earnings figures (EPS
// estimate, prior-quarter actual, Multiple History/Next-FY multiples) --
// only meaningful on the ticker's own earnings day itself, the one window
// where "how recently we fetched" and "does this reflect the report" can
// actually diverge. Outside that window there's nothing ambiguous (report
// hasn't happened yet, or the calendar has already rolled past it to the
// next event), so this returns null and callers show no badge at all
// rather than a label stating the obvious on every ordinary day.
function _earningsFreshnessLabel(earningsDate,earningsHour,summaryTsEpoch){
  if(!earningsDate||earningsDate!==_todayET())return null;
  const boundary=_todayReportBoundaryEpoch(earningsHour);
  if(boundary==null)return null; // timing not confirmed -- can't say either way
  if(!summaryTsEpoch)return'Reflects pre-earnings data';
  return summaryTsEpoch>=boundary?'Updated post-earnings':'Reflects pre-earnings data';
}

// Companion to _todayET() -- returns the same "today" as an actual Date
// object (midnight ET, as a precise UTC instant), for comparisons that need
// Date arithmetic rather than string equality. Correctly adapts to EST vs
// EDT by reading the current UTC offset directly rather than hardcoding it.
function _todayETStart(){
  const dateStr=_todayET();
  const offsetFmt=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',timeZoneName:'shortOffset'});
  const offsetPart=offsetFmt.formatToParts(new Date()).find(p=>p.type==='timeZoneName')?.value||'GMT-5';
  const offsetHours=parseInt(offsetPart.replace('GMT',''))||-5;
  const offsetStr=(offsetHours<=0?'-':'+')+String(Math.abs(offsetHours)).padStart(2,'0')+':00';
  return new Date(dateStr+'T00:00:00'+offsetStr);
}

// A past calendar observation is not proof of an earnings announcement.
// A future report in the same ~quarter window is positive evidence that an
// automatically tracked past date may be a superseded estimate. Never
// override a user's explicit correction with this heuristic.
function _earningsConflictsWithUpcoming(ticker,pastDate){
  if(!pastDate)return false;
  const next=S.get('snap_'+ticker)?.earningsDate;
  if(!next||next<=pastDate||next<_todayET())return false;
  const delta=(Date.parse(next+'T12:00:00Z')-Date.parse(pastDate+'T12:00:00Z'))/86400000;
  return delta>0&&delta<=45;
}
// Yahoo earningsHistory entries use fiscal-quarter dates, not announcement
// dates. Require a reported EPS actual for a quarter ending 0-75 days before
// the proposed announcement, and no subsequent quarterly actual before it.
function _hasEarningsActualEvidence(ticker,eventDate){
  if(!eventDate||_earningsDateSuppressed(ticker,eventDate)||_earningsConflictsWithUpcoming(ticker,eventDate))return false;
  const history=S.get('snap_'+ticker)?.earningsHistoryYahoo||[];
  return history.some(e=>{
    if(!e.date||e.epsActual==null||!Number.isFinite(Number(e.epsActual)))return false;
    const days=(Date.parse(eventDate+'T12:00:00Z')-Date.parse(e.date+'T12:00:00Z'))/86400000;
    return days>=0&&days<=75;
  });
}
function _isVerifiedEarningsDate(ticker,date){
  if(_earningsDateSuppressed(ticker,date))return false; // never verify a date the user marked as not happening
  // Retain legacy historical data outside the latest 90-day window; Yahoo
  // often returns only four fiscal quarters, not the full chart history.
  const age=(_todayETStart().getTime()-Date.parse(date+'T12:00:00Z'))/86400000;
  return age>90||_hasEarningsActualEvidence(ticker,date);
}
function _earningsHistoryIsUsable(ticker,entry){
  if(!entry)return false;
  if(entry.override||entry.source==='manual'||entry.source==='manual-override')return true;
  const date=entry.date;
  if(_earningsConflictsWithUpcoming(ticker,date))return false;
  if(!_isVerifiedEarningsDate(ticker,date))return false;
  // Automatically collected calendar dates are estimates, not verified
  // announcements. Keep older legacy data, but never call a recently
  // promoted observation confirmed without independent evidence.
  return true;
}

// Mines Finnhub calendar entries that are today or in the past into
// earnings_confirmed_<ticker>, deduping against existing entries (within a
// 4-day window, to tolerate minor date-shift noise between sources) and
// evicting anything beyond the _EARN_EVICT_DAYS retention window. Shared by
// all three refresh paths (loadTicker, refreshSingleTicker, prefetch.js) --
// previously three separate copies of this exact logic existed, which is
// how a same-day date-comparison bug ended up fixed in two copies but
// missed in the third during an earlier pass.
function _supplementConfirmedEarnings(ticker,earningsCalendar){
  try{
    const conf=S.get('earnings_confirmed_'+ticker)||[];
    let changed=false;
    (earningsCalendar||[]).filter(e=>e.date&&e.date<=_todayET()).forEach(e=>{
      if(!_hasEarningsActualEvidence(ticker,e.date))return;
      if(conf.some(c=>Math.abs(Date.parse(c.date)-Date.parse(e.date))<4*86400000))return;
      conf.push({date:e.date,hour:e.hour||null,addedTs:nowPT()});changed=true;
    });
    if(changed)S.set('earnings_confirmed_'+ticker,conf.slice(-20));
  }catch{}
}

// Remove options_exp_<ticker>_<date> keys where <date> has already passed --
// an expired option chain has zero future value. Previously these only got
// cleaned up when a ticker was removed from the watchlist entirely, so for
// any ticker that stays on the watchlist, old per-expiry keys accumulated
// forever as monthly expirations rolled forward. Safe regardless of whatever
// "current" expiration set is in play: a held position can't have a past
// expDate without already having been auto-evicted elsewhere in the app, so
// this doesn't need to reconcile against any specific selection to be correct.
// Future standard monthly expirations from Yahoo metadata. Compare date strings in
// UTC (not local midnight) so the expiration remains selectable on its date.
function _futureMonthlyOptionPairs(rawTimestamps, today=fmtDate(new Date())){
  const pairs=(rawTimestamps||[]).filter(ts=>Number.isFinite(ts)&&ts>0).map(ts=>({ts,date:new Date(ts*1000).toISOString().slice(0,10)})).filter(p=>p.date>=today).sort((a,b)=>a.date.localeCompare(b.date));
  const monthly=pairs.filter(p=>{const d=new Date(p.date+'T12:00:00Z');return(d.getUTCDay()===5||d.getUTCDay()===4)&&d.getUTCDate()>=15&&d.getUTCDate()<=21;});
  return (monthly.length?monthly:pairs).slice(0,3);
}

function _pruneExpiredOptionExpiries(ticker){
  try{
    const prefix='options_exp_'+ticker+'_';
    const today=fmtDate(new Date());
    Object.keys(localStorage).filter(k=>k.startsWith(prefix)).forEach(k=>{
      const date=k.slice(prefix.length);
      if(date&&date<today)S.del(k);
    });
  }catch{}
}

function sleep(ms){return new Promise(r=>setTimeout(r,ms));}

function avg(arr){const v=arr.filter(x=>x!==null&&!isNaN(x));return v.length?v.reduce((a,b)=>a+b,0)/v.length:null;}

function stdDev(arr){const a=avg(arr);if(a===null)return null;const v=arr.filter(x=>x!==null&&!isNaN(x));return Math.sqrt(v.reduce((s,x)=>s+(x-a)**2,0)/v.length);}

// Filters null closes first -- without this, a single missing/failed-fetch
// day (a null in the array, which this app's own history caching produces
// often enough that other callers already filter for it externally) gets
// coerced to 0 by JS's subtraction, producing a fake huge gain or loss at
// that point and corrupting every 14-day window containing it. Previously
// only 2 of 6 call sites pre-filtered before calling this -- the rest,
// including the watchlist/ticker RSI badge, were exposed to this. Filtering
// once here, internally, fixes all of them at once regardless of what any
// given caller remembers to do.
// Standard Wilder RSI(period). Each day's average gain/loss is a
// recursive exponential smooth of the PRIOR day's average (weight
// (period-1)/period) plus today's gain/loss (weight 1/period) -- NOT an
// independently recomputed simple average over a fresh rolling window
// every day, which is what this function did before. Confirmed via a
// hand-computed worked example that the two methods can disagree by
// several RSI points -- enough to flip which side of the 30/70 threshold
// a ticker reads on (see tests/rsi.test.js).
//
// Returns an array the SAME LENGTH as `closes`, with explicit `null` at
// any position that either (a) was itself null in the input, or (b)
// doesn't yet have `period` full lookback days of real price data behind
// it (including right after a null -- a genuine data gap resets the
// smoothing rather than silently blending a stale average across it,
// the same way a freshly-listed instrument would have to start over).
// rsi[k] always corresponds to closes[k] -- no caller needs to know
// `period` to map an RSI index back to a closes index, and no caller
// should pre-filter nulls out of `closes` before calling this (doing so
// only reintroduces the exact misalignment this design avoids: every
// caller in this codebase that does its own null-filtering first is
// filtering a throwaway LOCAL copy purely to avoid gap-triggered resets
// mattering to it, never to reconstruct a closes-index mapping
// afterward). A caller checking "is there a usable RSI at all" must
// check the actual last non-null value, not just `.length` -- length is
// now always closes.length, whether or not any real value exists in it.
function computeRSI(closes,period=14){
  const result=new Array(closes.length).fill(null);
  let avgGain=null,avgLoss=null,seedCount=0,sumGain=0,sumLoss=0,prev=null;
  for(let i=0;i<closes.length;i++){
    const c=closes[i];
    if(c==null){avgGain=avgLoss=null;seedCount=0;sumGain=0;sumLoss=0;prev=null;continue;}
    if(prev==null){prev=c;continue;} // first real close after a gap (or the series start) -- no change to measure yet
    const change=c-prev;prev=c;
    const gain=change>0?change:0,loss=change<0?-change:0;
    if(avgGain==null){
      // Seeding the initial window -- Wilder's own convention: the first
      // `period` changes are a plain average, and recursive smoothing
      // only begins on the next one after that.
      sumGain+=gain;sumLoss+=loss;seedCount++;
      if(seedCount===period){
        avgGain=sumGain/period;avgLoss=sumLoss/period;
        result[i]=avgLoss===0?100:100-100/(1+avgGain/avgLoss);
      }
      continue;
    }
    avgGain=(avgGain*(period-1)+gain)/period;
    avgLoss=(avgLoss*(period-1)+loss)/period;
    result[i]=avgLoss===0?100:100-100/(1+avgGain/avgLoss);
  }
  return result;
}

// EMA seeded with a simple moving average of the first `period` values (the
// conventional seeding method), then computed recursively forward. Unlike
// Bollinger Bands' fixed-lookback SMA, EMA carries decaying memory of ALL
// prior values -- so callers should always pass the full available closes
// history, not a small display-window buffer, and let early convergence
// imprecision decay away before the actually-displayed window starts,
// rather than needing a fixed lookback-buffer constant the way a bounded
// SMA/stddev computation does.
function computeEMA(closes,period){
  const filtered=closes.filter(c=>c!=null);
  const result=new Array(filtered.length).fill(null);
  if(filtered.length<period)return result;
  const k=2/(period+1);
  result[period-1]=avg(filtered.slice(0,period));
  for(let i=period;i<filtered.length;i++)result[i]=filtered[i]*k+result[i-1]*(1-k);
  return result;
}

// MACD: fast EMA minus slow EMA (the MACD line), a signal line (EMA of that
// difference), and the histogram (their gap). Always pass the full
// available closes history -- see computeEMA's comment on why.
function computeMACD(closes,fast=12,slow=26,signalPeriod=9){
  const filtered=closes.filter(c=>c!=null);
  const emaFast=computeEMA(filtered,fast),emaSlow=computeEMA(filtered,slow);
  const macdLine=filtered.map((_,i)=>(emaFast[i]!=null&&emaSlow[i]!=null)?emaFast[i]-emaSlow[i]:null);
  const firstValidIdx=macdLine.findIndex(v=>v!=null);
  const signalLine=new Array(macdLine.length).fill(null);
  if(firstValidIdx>=0){
    const signalOnly=computeEMA(macdLine.slice(firstValidIdx),signalPeriod);
    for(let i=0;i<signalOnly.length;i++)signalLine[firstValidIdx+i]=signalOnly[i];
  }
  const histogram=macdLine.map((v,i)=>(v!=null&&signalLine[i]!=null)?v-signalLine[i]:null);
  return{macdLine,signalLine,histogram};
}

// Plain-fact status line for the MACD chart -- deliberately states only
// directly-observable facts (zero-line side, days since the current
// MACD-vs-signal relationship began, histogram momentum direction), never
// a synthesized buy/sell verdict. MACD is prone to false crossovers in
// sideways/choppy conditions, which is exactly the kind of judgment call
// that shouldn't be automated into a confident-sounding conclusion.
function _macdStatusText(macdLine,signalLine,histogram){
  let i=macdLine.length-1;
  while(i>=0&&(macdLine[i]==null||signalLine[i]==null))i--;
  if(i<0)return'';
  const aboveZero=macdLine[i]>=0;
  const bullish=macdLine[i]>signalLine[i];
  let daysSince=0,j=i;
  while(j>0&&macdLine[j-1]!=null&&signalLine[j-1]!=null&&((macdLine[j-1]>signalLine[j-1])===bullish)){daysSince++;j--;}
  const crossoverText=(j===0&&macdLine[0]!=null)?`${bullish?'bullish':'bearish'} bias since chart start`:`${bullish?'bullish':'bearish'} crossover ${daysSince===0?'today':daysSince+'d ago'}`;
  let histTrend='';
  const h0=histogram[i],hPrior=histogram[Math.max(i-3,0)];
  if(h0!=null&&hPrior!=null&&i>0)histTrend=Math.abs(h0)>Math.abs(hPrior)?'histogram momentum strengthening':'histogram momentum fading';
  return`${aboveZero?'Above':'Below'} zero, ${crossoverText}${histTrend?', '+histTrend:''}`;
}

// Backtests RSI as a signal: for each historical episode where RSI crossed
// into oversold (<30) or overbought (>70) territory, computes the stock's
// forward return over several windows, compared against a baseline of the
// same ticker's average forward return from any random day. Counts
// TRANSITIONS into a zone, not every day spent in it, since RSI typically
// stays under 30 for several consecutive days during one episode -- treating
// each of those days as a separate "occurrence" would inflate the sample
// with observations that aren't actually independent. Cache-only, no new
// fetches -- reads only from already-cached hist2y_.
const RSI_BACKTEST_WINDOWS=[5,10,20];
const RSI_OVERSOLD_THRESHOLD=30,RSI_OVERBOUGHT_THRESHOLD=70;
const RSI_RECENT_EXIT_DAYS=10; // how long a "recently left" badge stays visible after exiting a zone

// Determines whether a ticker is CURRENTLY in oversold/overbought territory,
// or recently LEFT one within the last RSI_RECENT_EXIT_DAYS trading days --
// the shared basis for both the watchlist badge and the ticker page card.
// Uses the exact same threshold-crossing rule the backtest itself uses, so
// the badge and the stats displayed alongside it never disagree about what
// counts as "in" a zone. Returns null if neither condition applies (stock
// is neutral and didn't recently leave a zone).
//
// "Currently in" never expires -- it's a present state, not stale news, so
// a stock that's been oversold for three weeks still shows it, with the
// duration as context for you to judge. "Recently left" is capped at
// RSI_RECENT_EXIT_DAYS, since an exit that happened weeks ago isn't timely
// anymore.
function _getRSIRecentTransition(ticker,preloadedHist2y){
  try{
    const h2=preloadedHist2y||S.get('hist2y_'+ticker);
    if(!h2?.closes?.length||h2.closes.length<80)return null;
    const closes=h2.closes;
    const rsi=computeRSI(closes,14);
    // rsi.length is now always closes.length, whether or not a real value
    // exists anywhere in it -- find the actual last non-null entry rather
    // than assuming the final position is valid.
    let lastIdx=rsi.length-1;
    while(lastIdx>=0&&rsi[lastIdx]==null)lastIdx--;
    if(lastIdx<0)return null;
    const lastRSI=rsi[lastIdx];
    const isOversold=lastRSI<RSI_OVERSOLD_THRESHOLD;
    const isOverbought=lastRSI>RSI_OVERBOUGHT_THRESHOLD;

    if(isOversold||isOverbought){
      const zone=isOversold?'oversold':'overbought';
      const inZone=isOversold?(v=>v<RSI_OVERSOLD_THRESHOLD):(v=>v>RSI_OVERBOUGHT_THRESHOLD);
      let days=0;
      for(let k=lastIdx;k>=0;k--){
        // A null here is a genuine data gap (or the pre-seeding window) --
        // treat it the same as the old implementation effectively did by
        // not having a position there at all: it breaks the streak rather
        // than being silently coerced by `null<30`/`null>70` (both of
        // which evaluate against 0, not "no data").
        if(rsi[k]==null)break;
        if(inZone(rsi[k]))days++;
        else break;
      }
      return{zone,phase:'in',days,rsi:lastRSI};
    }

    // Not currently in a zone -- scan the last RSI_RECENT_EXIT_DAYS
    // transitions forward; the last (most recent) exit found in this
    // window, if any, is what we want. No need for backward-walking logic
    // here since we already know today is neutral.
    let exitZone=null,daysSinceExit=null;
    const startK=Math.max(1,lastIdx-RSI_RECENT_EXIT_DAYS+1);
    for(let k=startK;k<=lastIdx;k++){
      if(rsi[k-1]==null||rsi[k]==null)continue; // a data gap in this window -- no transition can be read across it
      const prevOversold=rsi[k-1]<RSI_OVERSOLD_THRESHOLD;
      const prevOverbought=rsi[k-1]>RSI_OVERBOUGHT_THRESHOLD;
      const currOversold=rsi[k]<RSI_OVERSOLD_THRESHOLD;
      const currOverbought=rsi[k]>RSI_OVERBOUGHT_THRESHOLD;
      if(prevOversold&&!currOversold){exitZone='oversold';daysSinceExit=lastIdx-k;}
      if(prevOverbought&&!currOverbought){exitZone='overbought';daysSinceExit=lastIdx-k;}
    }
    if(exitZone!=null)return{zone:exitZone,phase:'left',days:daysSinceExit,rsi:lastRSI};
    return null;
  }catch{return null;}
}

function _computeRSIBacktestForTicker(ticker){
  try{
    const h2=S.get('hist2y_'+ticker);
    if(!h2?.closes?.length||h2.closes.length<80)return null; // need enough history for RSI + forward windows to be meaningful
    const closes=h2.closes;
    const rsiPeriod=14;
    const rsi=computeRSI(closes,rsiPeriod); // rsi[k] corresponds directly to closes[k] -- see computeRSI's own comment

    // Detect episodes: both entering a zone (first day RSI crosses in, not
    // every day spent there) and leaving it (first day RSI crosses back out).
    // Entering measures "what happens once a stock looks stretched"; leaving
    // measures "what happens once that stretched condition has actually
    // resolved" -- a genuinely different question, since RSI can stay
    // oversold for a while during an ongoing decline (entering doesn't mean
    // the move is over).
    const oversoldEnterIdx=[],oversoldExitIdx=[];
    const overboughtEnterIdx=[],overboughtExitIdx=[];
    // null = "no known prior state" -- true/false only once we've actually
    // observed a real reading. Starts null (haven't seen anything yet) and
    // resets to null on every gap, so a transition is only ever recorded
    // when there's a genuine prior observation to transition FROM. Without
    // this, the very first valid RSI reading (if already oversold/
    // overbought) read as a fabricated "entry" with no actual preceding
    // observation, and a gap's stale pre-gap state could keep being
    // compared against readings on the other side of the gap -- silently
    // connecting two logically disconnected stretches of history.
    let wasOversold=null,wasOverbought=null;
    for(let k=0;k<rsi.length;k++){
      const v=rsi[k];
      // rsi[k] now corresponds directly to closes[k] -- computeRSI no
      // longer strips nulls or shortens the array, so no +rsiPeriod
      // offset is needed (or correct) here anymore. A null position
      // (pre-seeding window, or a genuine data gap) has no signal to
      // read -- skip it rather than let `null<30`/`null>70` silently
      // evaluate against 0, AND reset the known-state trackers, since
      // whatever zone we were in before the gap isn't a trustworthy
      // predecessor for whatever comes after it.
      if(v==null){wasOversold=null;wasOverbought=null;continue;}
      const closeIdx=k;
      const isOversold=v<RSI_OVERSOLD_THRESHOLD;
      const isOverbought=v>RSI_OVERBOUGHT_THRESHOLD;
      if(wasOversold!=null){
        if(isOversold&&!wasOversold)oversoldEnterIdx.push(closeIdx);
        if(!isOversold&&wasOversold)oversoldExitIdx.push(closeIdx);
      }
      if(wasOverbought!=null){
        if(isOverbought&&!wasOverbought)overboughtEnterIdx.push(closeIdx);
        if(!isOverbought&&wasOverbought)overboughtExitIdx.push(closeIdx);
      }
      wasOversold=isOversold;
      wasOverbought=isOverbought;
    }

    const summarize=(idxList,n)=>{
      const rets=idxList.map(idx=>fwdReturn(closes,idx,n)).filter(r=>r!=null);
      if(!rets.length)return null;
      const avgReturn=rets.reduce((a,b)=>a+b,0)/rets.length;
      const pctPositive=rets.filter(r=>r>0).length/rets.length*100;
      return{count:rets.length,avgReturn,pctPositive};
    };

    const baselineFor=(n)=>{
      const rets=[];
      for(let i=0;i<closes.length-n;i++){
        const r=fwdReturn(closes,i,n);
        if(r!=null)rets.push(r);
      }
      if(!rets.length)return null;
      return rets.reduce((a,b)=>a+b,0)/rets.length;
    };

    const buildDirection=(idxList)=>{
      const d={occurrences:idxList.length,windows:{}};
      RSI_BACKTEST_WINDOWS.forEach(n=>{
        const s=summarize(idxList,n);
        const baseline=baselineFor(n);
        d.windows[n]=s?{...s,baseline,excess:baseline!=null?s.avgReturn-baseline:null}:null;
      });
      return d;
    };

    return{
      ticker,totalDays:closes.length,
      oversoldEnter:buildDirection(oversoldEnterIdx),
      oversoldExit:buildDirection(oversoldExitIdx),
      overboughtEnter:buildDirection(overboughtEnterIdx),
      overboughtExit:buildDirection(overboughtExitIdx)
    };
  }catch{return null;}
}

// Pools raw episodes (not per-ticker averages) across every ticker in a
// given list, for a much larger combined sample size than any single ticker
// could offer alone. Same cache-only, zero-new-fetch design as the
// per-ticker version.
function _computeRSIBacktestAggregate(tickers){
  const CATEGORIES=['oversoldEnter','oversoldExit','overboughtEnter','overboughtExit'];
  const pooled={};
  CATEGORIES.forEach(cat=>{
    pooled[cat]={};
    RSI_BACKTEST_WINDOWS.forEach(n=>{pooled[cat][n]=[];});
  });
  const baselinePooled={};
  RSI_BACKTEST_WINDOWS.forEach(n=>{baselinePooled[n]=[];});
  let tickersWithData=0;
  const totalEpisodes={oversoldEnter:0,oversoldExit:0,overboughtEnter:0,overboughtExit:0};

  tickers.forEach(t=>{
    try{
      const h2=S.get('hist2y_'+t);
      if(!h2?.closes?.length||h2.closes.length<80)return;
      const closes=h2.closes;
      const rsiPeriod=14;
      const rsi=computeRSI(closes,rsiPeriod);
      tickersWithData++;

      const idxByCat={oversoldEnter:[],oversoldExit:[],overboughtEnter:[],overboughtExit:[]};
      // Same fix as _computeRSIBacktestForTicker above -- see its comment
      // for the full explanation. null = no known prior state.
      let wasOversold=null,wasOverbought=null;
      for(let k=0;k<rsi.length;k++){
        const v=rsi[k];
        if(v==null){wasOversold=null;wasOverbought=null;continue;}
        const closeIdx=k;
        const isOversold=v<RSI_OVERSOLD_THRESHOLD;
        const isOverbought=v>RSI_OVERBOUGHT_THRESHOLD;
        if(wasOversold!=null){
          if(isOversold&&!wasOversold)idxByCat.oversoldEnter.push(closeIdx);
          if(!isOversold&&wasOversold)idxByCat.oversoldExit.push(closeIdx);
        }
        if(wasOverbought!=null){
          if(isOverbought&&!wasOverbought)idxByCat.overboughtEnter.push(closeIdx);
          if(!isOverbought&&wasOverbought)idxByCat.overboughtExit.push(closeIdx);
        }
        wasOversold=isOversold;
        wasOverbought=isOverbought;
      }
      CATEGORIES.forEach(cat=>{totalEpisodes[cat]+=idxByCat[cat].length;});

      RSI_BACKTEST_WINDOWS.forEach(n=>{
        CATEGORIES.forEach(cat=>{
          idxByCat[cat].forEach(idx=>{const r=fwdReturn(closes,idx,n);if(r!=null)pooled[cat][n].push(r);});
        });
        for(let i=0;i<closes.length-n;i++){
          const r=fwdReturn(closes,i,n);
          if(r!=null)baselinePooled[n].push(r);
        }
      });
    }catch{}
  });

  const summarizePool=(arr)=>{
    if(!arr.length)return null;
    const avgReturn=arr.reduce((a,b)=>a+b,0)/arr.length;
    const pctPositive=arr.filter(r=>r>0).length/arr.length*100;
    return{count:arr.length,avgReturn,pctPositive};
  };

  const result={tickersWithData,tickersTotal:tickers.length};
  CATEGORIES.forEach(cat=>{
    const d={occurrences:totalEpisodes[cat],windows:{}};
    RSI_BACKTEST_WINDOWS.forEach(n=>{
      const s=summarizePool(pooled[cat][n]);
      const baseline=summarizePool(baselinePooled[n])?.avgReturn;
      d.windows[n]=s?{...s,baseline,excess:baseline!=null?s.avgReturn-baseline:null}:null;
    });
    result[cat]=d;
  });

  return result;
}

// Ranks tickers by excess return for a given category/window -- "which
// stocks show the strongest signal," not just "does the signal work in
// general." Filtered by a minimum occurrence floor so a ticker with 2 lucky
// episodes can't misleadingly top the list; sorted descending by excess
// return (callers wanting "biggest downside" for overbought reverse or
// slice from the tail). Cache-only, no new fetches.
function _computeRSIBacktestRanking(tickers,category,window,minOccurrences){
  minOccurrences=minOccurrences||4;
  const rows=[];
  tickers.forEach(t=>{
    const result=_computeRSIBacktestForTicker(t);
    if(!result)return;
    const d=result[category];
    if(!d||d.occurrences<minOccurrences)return;
    const w=d.windows[window];
    if(!w||w.excess==null)return;
    rows.push({ticker:t,occurrences:d.occurrences,avgReturn:w.avgReturn,pctPositive:w.pctPositive,excess:w.excess});
  });
  rows.sort((a,b)=>b.excess-a.excess);
  return rows;
}

// ─── Gap Fill tracking ──────────────────────────────────────────────────
// A "gap" here is the classic definition: today's Open differs from
// yesterday's Close by at least GAP_SIZE_THRESHOLD_PCT. Not an intraday
// gap. "Filled" means a later day's High/Low actually traded back through
// the prior close level -- checked via High/Low, not Close, since a gap
// can fill intraday on a day whose own close never gets there (Close-only
// would understate/delay apparent fills). This is a full-dataset
// inventory, not a fixed-window backtest like RSI -- every qualifying gap
// found in cached history, with its fill status, to the extent the cache
// has data for.
//
// Cache-only, no new fetches -- opens/highs/lows are already part of the
// same Yahoo response hist2y_ was already fetching (previously discarded,
// not previously absent). Requires a hist2y_ entry written after this
// feature shipped; older entries won't have opens/highs/lows until their
// next natural refresh -- gracefully returns null rather than erroring on
// those, same tolerance pattern used for the tsEpoch migration.
const GAP_SIZE_THRESHOLD_PCT=2;
const GAP_RECENT_DAYS=10;        // how long an unfilled gap stays flagged as "recent"
const GAP_FILLED_RECENT_DAYS=10; // how long a filled gap stays flagged as "recently filled"

function _computeGapEvents(ticker,preloadedHist2y){
  try{
    const h2=preloadedHist2y||S.get('hist2y_'+ticker);
    if(!h2?.closes?.length||!h2.opens||!h2.highs||!h2.lows)return null;
    const{closes,opens,highs,lows}=h2;
    const n=closes.length;
    const events=[];
    for(let i=1;i<n;i++){
      const prevClose=closes[i-1],open=opens[i];
      if(prevClose==null||open==null||prevClose<=0)continue;
      const gapPct=(open-prevClose)/prevClose*100;
      if(Math.abs(gapPct)<GAP_SIZE_THRESHOLD_PCT)continue;
      const direction=gapPct>0?'up':'down';
      // Fill check starts at the gap day itself (index i), not i+1 -- a
      // weak gap can fade and fill intraday on the very day it opens.
      let filledIdx=null;
      for(let k=i;k<n;k++){
        if(direction==='up'){
          if(lows[k]!=null&&lows[k]<=prevClose){filledIdx=k;break;}
        }else{
          if(highs[k]!=null&&highs[k]>=prevClose){filledIdx=k;break;}
        }
      }
      events.push({
        index:i,direction,gapPct,prevClose,open,
        filled:filledIdx!=null,
        daysToFill:filledIdx!=null?filledIdx-i:null,
        daysSince:n-1-i // trading days between the gap and the most recent cached day
      });
    }
    return events;
  }catch{return null;}
}

// Computes a right-censoring-free fill stat at one fixed horizon (in
// trading days). The naive version of this stat -- filled/total across
// EVERY gap regardless of age -- is biased two ways: a gap from
// yesterday and a gap from 18 months ago get counted as equivalent
// observations even though the recent one hasn't had a fair chance to
// resolve yet (dragging the fill rate down), and averaging days-to-fill
// over only the FILLED gaps silently excludes the longest-running open
// ones, the exact opposite direction of bias (dragging the average up
// -- excluded, not averaged in as slow outliers -- so the reported
// number looks faster than reality).
// The fix: only ever compare a gap against a horizon it's actually old
// enough to have been fully observed for (daysSince>=horizonDays) --
// a gap can't be judged "did it fill within 20 days" until at least 20
// trading days have actually passed for it. Every eligible gap's
// outcome at that horizon IS fully known by construction (filled by
// then, or not), so there's nothing left to average or censor.
function _gapHorizonStat(list,horizonDays){
  const eligible=list.filter(e=>e.daysSince>=horizonDays);
  if(!eligible.length)return{eligible:0,filledCount:0,openCount:0,filledPct:null,openPct:null};
  const filledCount=eligible.filter(e=>e.filled&&e.daysToFill<=horizonDays).length;
  const openCount=eligible.length-filledCount;
  return{eligible:eligible.length,filledCount,openCount,filledPct:filledCount/eligible.length*100,openPct:openCount/eligible.length*100};
}

// Per-ticker fill-rate/avg-days summary. Small per-ticker sample size over
// 2 years of history, same caveat as the RSI Backtest -- the aggregate
// view across the watchlist is the more statistically meaningful lens.
function _computeGapSummaryForTicker(ticker,preloadedHist2y){
  const events=_computeGapEvents(ticker,preloadedHist2y);
  if(!events)return null;
  const summarizeDir=(dir)=>{
    const list=events.filter(e=>e.direction===dir);
    return{
      count:list.length,
      filledCount:list.filter(e=>e.filled).length, // unbounded raw count -- not a rate/average, so not subject to the censoring bias above
      horizons:{
        sameDay:_gapHorizonStat(list,0),
        within5:_gapHorizonStat(list,5),
        within20:_gapHorizonStat(list,20),
        within60:_gapHorizonStat(list,60), // .openPct here IS "still open after 60 days", over the same eligible set
      },
    };
  };
  return{ticker,totalGaps:events.length,up:summarizeDir('up'),down:summarizeDir('down'),events};
}

// Pools raw gap events across every ticker in a given list -- mirrors
// _computeRSIBacktestAggregate's approach for a much larger combined
// sample than any single ticker offers alone.
function _computeGapAggregate(tickers){
  let allUp=[],allDown=[];
  let tickersWithData=0;
  tickers.forEach(t=>{
    const events=_computeGapEvents(t);
    if(!events)return;
    tickersWithData++;
    events.forEach(e=>{(e.direction==='up'?allUp:allDown).push(e);});
  });
  const summarize=(list)=>({
    count:list.length,
    filledCount:list.filter(e=>e.filled).length,
    horizons:{
      sameDay:_gapHorizonStat(list,0),
      within5:_gapHorizonStat(list,5),
      within20:_gapHorizonStat(list,20),
      within60:_gapHorizonStat(list,60),
    },
  });
  return{up:summarize(allUp),down:summarize(allDown),tickersWithData,tickersTotal:tickers.length};
}

// Badge-relevant status: a recent unfilled gap (still open, worth
// watching), or a gap that filled recently (pattern just resolved). Same
// "current state takes priority over recently-resolved state" framing as
// _getRSIRecentTransition. Returns null if neither applies.
function _getRecentGapStatus(ticker,preloadedHist2y){
  const events=_computeGapEvents(ticker,preloadedHist2y);
  if(!events||!events.length)return null;
  const recentUnfilled=[...events].reverse().find(e=>!e.filled&&e.daysSince<=GAP_RECENT_DAYS);
  if(recentUnfilled)return{status:'unfilled',...recentUnfilled};
  const recentlyFilled=[...events].reverse().find(e=>e.filled&&(e.daysSince-e.daysToFill)<=GAP_FILLED_RECENT_DAYS);
  if(recentlyFilled)return{status:'filled',...recentlyFilled};
  return null;
}

// Filters the Gap Fill event LIST (not the summary stats above it, which
// always need both filled and unfilled gaps to compute a meaningful fill
// rate) to open-only vs. all. Shared between the Ticker page card and
// Dashboard's individual-ticker view -- one standing preference, not two
// independent ones. Defaults to 'open': for a wheel strategy, an unfilled
// gap is the actionable signal (a level price may still return to),
// whereas a filled one has already resolved.
function getGapListFilterMode(){return S.get('gap_list_filter')||'open';}
function setGapListFilterMode(mode){
  S.set('gap_list_filter',mode);
  // Both tab panels stay in the DOM at once (hidden via CSS, not removed),
  // so refresh keys off which tab is actually active rather than querying
  // by id -- two simultaneously-present same-id elements would otherwise
  // resolve ambiguously to whichever is first in document order.
  if(typeof _activeTabName!=='undefined'&&_activeTabName==='ticker'){
    const t=document.getElementById('ticker-select')?.value||currentTicker;
    const listEl=document.getElementById('gap-fill-list-ticker');
    if(t&&listEl){
      const hist2y=S.get('hist2y_'+t);
      const cardEl=listEl.closest('.card');
      if(cardEl&&typeof _gapFillCardHtml==='function')cardEl.outerHTML=_gapFillCardHtml(t,hist2y);
    }
  }
  if(typeof _activeTabName!=='undefined'&&_activeTabName==='dashboard'&&typeof renderGapFillDashboard==='function')renderGapFillDashboard();
}

function formatStrike(x){return x===Math.floor(x)?x.toString():x.toFixed(2);}

function fmtCap(v){if(!v)return'N/A';if(v>=1e12)return`$${(v/1e12).toFixed(2)}T`;if(v>=1e9)return`$${(v/1e9).toFixed(2)}B`;if(v>=1e6)return`$${(v/1e6).toFixed(2)}M`;return`$${v}`;}

function computeVolumeProfile(closes,volumes,nBuckets=40,topN=5){const pairs=closes.map((c,i)=>[c,volumes[i]]).filter(([c,v])=>c&&v);if(!pairs.length)return{levels:[],centers:[],vols:[]};const allC=pairs.map(p=>p[0]);const mn=Math.min(...allC),mx=Math.max(...allC);const edges=Array.from({length:nBuckets+1},(_,i)=>mn+(mx-mn)*i/nBuckets);const centers=edges.slice(0,-1).map((e,i)=>(e+edges[i+1])/2);const bvols=new Array(nBuckets).fill(0);pairs.forEach(([price,vol])=>{let idx=edges.slice(1).findIndex(e=>price<=e);if(idx<0)idx=nBuckets-1;bvols[idx]+=vol;});const topIdxs=[...bvols.entries()].sort((a,b)=>b[1]-a[1]).slice(0,topN).map(e=>e[0]);return{levels:topIdxs.map(i=>centers[i]).sort((a,b)=>a-b),centers,vols:bvols};}

function getRoundNumbers(price,w=0.25){const low=price*(1-w),high=price*(1+w);const step=price>=500?50:price>=100?25:price>=50?10:5;const rounds=[];let v=Math.floor(low/step)*step;while(v<=high){if(v>=low&&v<=high)rounds.push(v);v+=step;}return rounds;}

// Formats a support/resistance (or similar reference) price level for
// display such that, after rounding, a level genuinely above currentPrice
// can never display as equal to or less than currentPrice's own displayed
// value -- and symmetrically for a level below. This controls DISPLAY
// PRECISION ONLY: whether a level counts as support or resistance must
// already be decided from the unrounded prices before calling this: this
// function never reclassifies, it only chooses how many decimals to show.
//
// Levels within half a cent of currentPrice are reported as "at current
// price" explicitly (atCurrent:true) rather than forced into an
// above/below framing that isn't meaningful at that distance -- callers
// should drop any "% above/below" wording and any buffer-based guidance
// (e.g. covered-call buffer) when atCurrent is true, since there's no
// meaningful room for either.
function formatVPLevel(level,currentPrice){
  const ATOL=0.005; // half a cent -- effectively the same price
  if(Math.abs(level-currentPrice)<ATOL)return{text:'$'+level.toFixed(2),atCurrent:true};
  const isAbove=level>currentPrice;
  for(let decimals=2;decimals<=4;decimals++){
    const lvlNum=parseFloat(level.toFixed(decimals));
    const curNum=parseFloat(currentPrice.toFixed(decimals));
    if(isAbove?lvlNum>curNum:lvlNum<curNum)return{text:'$'+level.toFixed(decimals),atCurrent:false};
  }
  // Given the ATOL guard above already requires at least a half-cent gap,
  // 4 decimals is always enough to preserve ordering -- this is an honesty
  // fallback for a case that shouldn't be reachable, not a silent default.
  return{text:'$'+level.toFixed(4),atCurrent:false};
}

// computeIVR: Historical Volatility Rank (HVR)
// Compares today's 21-day realized volatility against its own 1-year range.
// Apples-to-apples comparison eliminates the volatility risk premium bias.
// Returns 0-100 where 100 = current vol at 1-year high, 0 = at 1-year low.
// Falls back to price-range proxy if hist2y not yet cached.
function computeIVR(ticker,w52h,w52l,price){
  try{
    // ── Primary: HVR from hist2y rolling realized volatility ─────────────
    const h2=S.get('hist2y_'+ticker);
    if(h2?.closes?.length>=63){
      const closes=h2.closes.filter(c=>c!=null&&c>0);
      if(closes.length>=63){
        // Daily log returns
        const logRet=[];
        for(let i=1;i<closes.length;i++){
          if(closes[i]>0&&closes[i-1]>0)logRet.push(Math.log(closes[i]/closes[i-1]));
        }
        // Rolling 21-day annualized HRV for each day
        const win=21;const annFactor=Math.sqrt(252);
        const hrvs=[];
        for(let i=win;i<=logRet.length;i++){
          const slice=logRet.slice(i-win,i);
          const m=slice.reduce((s,v)=>s+v,0)/win;
          const variance=slice.reduce((s,v)=>s+(v-m)*(v-m),0)/(win-1);
          hrvs.push(Math.sqrt(variance)*annFactor);
        }
        // Use last 252 windows (1 year) for the range
        const hrvWindow=hrvs.slice(-252);
        if(hrvWindow.length>=21){
          const currentHRV=hrvWindow[hrvWindow.length-1]; // most recent 21-day HRV
          const minHRV=Math.min(...hrvWindow);
          const maxHRV=Math.max(...hrvWindow);
          if(maxHRV>minHRV){
            // HVR: where does current realized vol sit in its own 1-year range?
            const hvr=(currentHRV-minHRV)/(maxHRV-minHRV)*100;
            return Math.min(100,Math.max(0,Math.round(hvr)));
          }
        }
      }
    }

    // ── Fallback: capped price-range proxy if hist2y not yet cached ───────
    // Cap rangeVol at 0.8 (80%) to prevent distortion from momentum stocks
    if(!w52h||!w52l||w52h<=w52l)return null;
    const rangeVol=Math.min((w52h-w52l)/w52l,0.8);
    // Get current ATM IV from options chain for fallback
    const nearEntry=_nearestExpEntry(ticker);
    if(!nearEntry)return null;
    const atm=[..._expPuts(nearEntry),..._expCalls(nearEntry)]
      .filter(o=>Math.abs(o.strike-price)/price<0.05&&o.impliedVolatility>0);
    if(!atm.length)return null;
    const currentIV=avg(atm.map(o=>o.impliedVolatility));
    return Math.min(100,Math.max(0,Math.round((currentIV/(rangeVol*0.6))*50)));

  }catch{return null;}
}

// Returns full HVR series aligned to hist2y timestamps for charting.
// Each value is 0-100 (where current 21-day HRV sits in its 1-year min-max range).
// Returns null if insufficient data.
// ── Earnings confirmed cache helpers ─────────────────────────────────────────
// earnings_pending_TICKER: future dates seen by the app, waiting to be promoted
// earnings_confirmed_TICKER: past dates promoted after they passed
// Both persist across watchlist removals. Eviction: 730 days + 10 day buffer.

const _EARN_EVICT_DAYS = 740;

// Save a future earnings date to the pending cache.
// If an entry exists within ±10 days, update it (Finnhub may correct date slightly).
// Only saves future dates.
function saveEarningsPending(ticker, date, hour){
  if(!ticker||!date)return;
  if(_earningsDateSuppressed(ticker,date))return; // user marked this provider date as not happening
  try{
    if(new Date(date)<=new Date())return; // only save future dates
    const pending=S.get('earnings_pending_'+ticker)||[];
    const existIdx=pending.findIndex(p=>Math.abs(new Date(p.date)-new Date(date))<11*86400000);
    if(existIdx>=0){
      // Update existing entry with latest Finnhub data
      pending[existIdx]={date,hour:hour||null,savedTs:nowPT()};
    }else{
      pending.push({date,hour:hour||null,savedTs:nowPT()});
    }
    // Keep only the 4 most recent pending entries (safety limit)
    pending.sort((a,b)=>b.date.localeCompare(a.date));
    S.set('earnings_pending_'+ticker,pending.slice(0,4));
  }catch{}
}

// Promote any pending dates that have now passed into the confirmed cache.
// Call on every fetch. Returns true if any entries were promoted.
function promoteEarningsPending(ticker){
  try{
    const pending=S.get('earnings_pending_'+ticker)||[];
    const future=[];
    const confirmed=S.get('earnings_confirmed_'+ticker)||[];
    let changed=false;
    pending.forEach(p=>{
      if(p.date>_todayET()){future.push(p);return;}
      if(_hasEarningsActualEvidence(ticker,p.date)&&
          !confirmed.some(c=>Math.abs(Date.parse(c.date)-Date.parse(p.date))<4*86400000)){
        confirmed.push({date:p.date,hour:p.hour||null,addedTs:nowPT()});changed=true;
      }
      // Retain an unverified past observation briefly for delayed EPS feeds.
      else if(!_hasEarningsActualEvidence(ticker,p.date)&&
          (_todayETStart().getTime()-Date.parse(p.date+'T12:00:00Z'))<14*86400000){future.push(p);}
    });
    if(changed)S.set('earnings_confirmed_'+ticker,confirmed.slice(-20));
    if(future.length!==pending.length)S.set('earnings_pending_'+ticker,future);
    return changed;
  }catch{return false;}
}

// ============================================================================
// Upcoming-earnings override (build 562)
//
// The provider (Finnhub's calendar) is the only source of the UPCOMING earnings
// date, and it can be wrong in two ways the app could not previously correct:
//   - stale: a date the company has since cancelled or moved (CrowdStrike kept
//     showing a Dec 1 report after it had already reported on Nov 23), and
//   - skipped: a date far too late because a quarter is missing (Corning showed
//     April when the next report is expected in late January).
//
// earnings_override_<TICKER> = {
//   mode: 'date' | 'none',
//   date, hour,              // mode 'date': the manual date (+ 'bmo'|'amc'|null)
//   providerDate/Hour,       // what the provider said when the override was saved
//   seenProviderDate/Hour,   // what it said on the most recent successful fetch
//   dismissedProviderDate,   // a changed provider date the user answered "Keep mine" to
//   setTs }
//
// It is stored SEPARATELY from snap_<T>, which is rebuilt on every fetch, so a
// partial or failed fetch can never wipe it. All three snap writers (prefetch.js,
// loadTicker and refreshSingleTicker in ticker.js) go through
// _resolveUpcomingEarnings(), so every consumer of snap.earningsDate inherits it.
//
//   mode 'date': shown instead of the provider's date until the manual date has
//     passed, or the provider catches up to the same date (override then drops).
//     If the provider later shows a DIFFERENT date than it did at save time, the
//     manual date keeps winning but a "Use it / Keep mine" prompt is surfaced.
//   mode 'none' ("already reported"): hides only the specific provider date that
//     was marked. If the provider moves on to another date, nothing is hidden
//     any more. The record is kept as a tombstone so the cancelled date can
//     never later be saved as pending or confirmed as a real report.
const _EARN_GAP_HINT_DAYS=130; // quarterly reporters are ~90 days apart; flag well beyond that

function _normalizeEarningsOverride(v){
  if(!v||typeof v!=='object')return null;
  const mode=(v.mode==='date'||v.mode==='none')?v.mode:null;
  if(!mode)return null;
  const iso=x=>(typeof x==='string'&&_isValidISODate(x))?x:null;
  const hr=h=>(h==='bmo'||h==='amc')?h:null;
  const o={
    mode,
    date:iso(v.date),hour:hr(v.hour),
    providerDate:iso(v.providerDate),providerHour:hr(v.providerHour),
    seenProviderDate:iso(v.seenProviderDate),seenProviderHour:hr(v.seenProviderHour),
    dismissedProviderDate:iso(v.dismissedProviderDate),
    setTs:(typeof v.setTs==='string')?v.setTs.slice(0,60):null
  };
  if(mode==='date'&&!o.date)return null;
  if(mode==='none'){if(!o.providerDate)return null;o.date=null;o.hour=null;}
  return o;
}
function getEarningsOverride(ticker){
  if(!ticker)return null;
  try{return _normalizeEarningsOverride(S.get('earnings_override_'+ticker));}catch{return null;}
}
// True if the user marked this provider date as not happening (a 'none' override).
function _earningsDateSuppressed(ticker,date){
  if(!date)return false;
  const ov=getEarningsOverride(ticker);
  return !!ov&&ov.mode==='none'&&ov.providerDate===date;
}
// Earliest provider row dated today or later (ET), or null. Null for a missing
// (failed) calendar as well as an empty one; callers needing the difference test
// Array.isArray(rows) themselves.
function _providerUpcomingEarnings(rows){
  if(!Array.isArray(rows))return null;
  const today=_todayET();
  const fut=rows.filter(e=>e&&typeof e.date==='string'&&e.date>=today).sort((a,b)=>a.date.localeCompare(b.date));
  return fut[0]?{date:fut[0].date,hour:fut[0].hour||null}:null;
}
// The one place the upcoming earnings date is decided. calendarRows is
// earnings?.earningsCalendar exactly as fetched: undefined/null when the fetch
// failed, an array (possibly empty) when it succeeded.
function _resolveUpcomingEarnings(ticker,calendarRows){
  const today=_todayET();
  const fetched=Array.isArray(calendarRows);
  const prov=_providerUpcomingEarnings(calendarRows);
  const out={date:prov?.date||null,hour:prov?.hour||null,source:'provider',manualKind:null,
    providerDate:prov?.date||null,providerHour:prov?.hour||null,providerChange:null};
  let ov=getEarningsOverride(ticker);
  if(!ov)return out;
  const key='earnings_override_'+ticker;
  try{
    // Remember what the provider says now (only from a successful fetch).
    if(fetched&&((prov?.date||null)!==ov.seenProviderDate||(prov?.hour||null)!==ov.seenProviderHour)){
      ov={...ov,seenProviderDate:prov?.date||null,seenProviderHour:prov?.hour||null};
      S.set(key,ov);
    }
    if(ov.mode==='date'){
      if(ov.date<today){S.del(key);return out;}               // manual date has passed
      if(prov&&prov.date===ov.date){S.del(key);return out;}   // provider caught up
      out.date=ov.date;out.hour=ov.hour;out.source='manual';out.manualKind='date';
      if(prov&&prov.date!==ov.providerDate&&prov.date!==ov.dismissedProviderDate)
        out.providerChange={date:prov.date,hour:prov.hour};
      return out;
    }
    // mode 'none'
    const age=(Date.parse(today+'T12:00:00Z')-Date.parse(ov.providerDate+'T12:00:00Z'))/86400000;
    if(age>_EARN_EVICT_DAYS+10){S.del(key);return out;}       // tombstone retention, matches pending/confirmed eviction
    if(ov.providerDate<today)return out;                      // date has passed: tombstone only
    if(prov&&prov.date!==ov.providerDate)return out;          // provider moved on: nothing left to hide
    out.date=null;out.hour=null;out.source='manual';out.manualKind='none';
    out.providerDate=ov.providerDate;out.providerHour=ov.providerHour;
    return out;
  }catch{return out;}
}
// The snap fields a resolution produces. Spread into every snap literal.
function _earningsSnapFields(res){
  return{
    earningsDate:res.date||null,earningsHour:res.hour||null,
    earningsSource:res.source||'provider',earningsManualKind:res.manualKind||null,
    earningsProviderDate:res.providerDate||null,earningsProviderHour:res.providerHour||null,
    earningsProviderChange:res.providerChange?res.providerChange.date:null
  };
}
// What the PROVIDER says, as recorded on a cached snap (a manual date on the snap
// is not the provider's).
function _snapProviderEarnings(snap){
  if(!snap)return{date:null,hour:null};
  if(snap.earningsSource==='manual')return{date:snap.earningsProviderDate||null,hour:snap.earningsProviderHour||null};
  return{date:snap.earningsDate||null,hour:snap.earningsHour||null};
}
function _removeEarningsPendingDate(ticker,date){
  try{
    const pending=S.get('earnings_pending_'+ticker)||[];
    const kept=pending.filter(p=>p&&p.date!==date);
    if(kept.length!==pending.length)S.set('earnings_pending_'+ticker,kept);
  }catch{}
}
// Push a resolution into the already-cached copies so every screen reflects a
// change immediately instead of waiting for the next refresh.
function _applyResolvedEarningsToCaches(ticker,res){
  try{
    const snap=S.get('snap_'+ticker);
    if(snap)S.set('snap_'+ticker,{...snap,..._earningsSnapFields(res)});
    const patchList=list=>res.date
      ?list.map(e=>e&&e.ticker===ticker?{...e,earningsDate:res.date,earningsHour:res.hour||null,
          ...(typeof daysUntilDate==='function'&&Object.prototype.hasOwnProperty.call(e,'daysUntil')?{daysUntil:daysUntilDate(res.date)??e.daysUntil}:{})}:e)
      :list.filter(e=>!(e&&e.ticker===ticker));
    const cached=S.get('earnings_data');
    if(cached&&Array.isArray(cached.data))S.set('earnings_data',{...cached,data:patchList(cached.data)});
    if(typeof earningsAllData!=='undefined'&&Array.isArray(earningsAllData))earningsAllData=patchList(earningsAllData);
  }catch{}
}
// Save a user correction. spec: {mode:'date',date,hour} or {mode:'none'}.
// Returns {ok:true} or {ok:false,reason}.
function setEarningsOverride(ticker,spec){
  if(!ticker||!spec)return{ok:false,reason:'Nothing to save'};
  const snap=S.get('snap_'+ticker);
  const prov=_snapProviderEarnings(snap);
  const today=_todayET();
  const prev=getEarningsOverride(ticker);
  let ov;
  if(spec.mode==='none'){
    if(!prov.date||prov.date<today)return{ok:false,reason:'No upcoming provider date to hide'};
    ov={mode:'none',date:null,hour:null,providerDate:prov.date,providerHour:prov.hour,
      seenProviderDate:prov.date,seenProviderHour:prov.hour,dismissedProviderDate:null,setTs:nowPT()};
  }else if(spec.mode==='date'){
    if(typeof spec.date!=='string'||!_isValidISODate(spec.date))return{ok:false,reason:'Enter a valid date'};
    if(spec.date<today)return{ok:false,reason:'The date must be today or later'};
    if(prov.date&&spec.date===prov.date)return{ok:false,reason:'The provider already shows that date'};
    ov={mode:'date',date:spec.date,hour:(spec.hour==='bmo'||spec.hour==='amc')?spec.hour:null,
      providerDate:prov.date,providerHour:prov.hour,seenProviderDate:prov.date,seenProviderHour:prov.hour,
      dismissedProviderDate:null,setTs:nowPT()};
  }else return{ok:false,reason:'Unknown correction'};
  S.set('earnings_override_'+ticker,ov);
  // Pending cache: drop a previous manual date, then either remove the date marked
  // as not happening, or record the manual date so it can be confirmed once it passes.
  if(prev&&prev.mode==='date'&&prev.date!==ov.date)_removeEarningsPendingDate(ticker,prev.date);
  if(ov.mode==='none')_removeEarningsPendingDate(ticker,ov.providerDate);
  else saveEarningsPending(ticker,ov.date,ov.hour);
  _applyResolvedEarningsToCaches(ticker,_resolveUpcomingEarnings(ticker,_calendarRowsFromOverride(ov)));
  return{ok:true};
}
// Rows to feed the resolver right after a save, built from what the provider said
// at save time (no network). Mirrors the shape of a calendar row.
function _calendarRowsFromOverride(ov){
  const d=ov.seenProviderDate;
  return d?[{date:d,hour:ov.seenProviderHour||null}]:[];
}
// Reset / "Use it": remove the override and show what the provider says.
function clearEarningsOverride(ticker){
  const ov=getEarningsOverride(ticker);
  if(!ov)return false;
  S.del('earnings_override_'+ticker);
  if(ov.mode==='date')_removeEarningsPendingDate(ticker,ov.date);
  const d=ov.seenProviderDate&&ov.seenProviderDate>=_todayET()?ov.seenProviderDate:null;
  _applyResolvedEarningsToCaches(ticker,{date:d,hour:d?ov.seenProviderHour:null,source:'provider',manualKind:null,
    providerDate:d,providerHour:d?ov.seenProviderHour:null,providerChange:null});
  return true;
}
// "Keep mine": stop prompting about the provider's current (changed) date.
function keepEarningsOverride(ticker){
  const ov=getEarningsOverride(ticker);
  if(!ov||ov.mode!=='date')return false;
  S.set('earnings_override_'+ticker,{...ov,dismissedProviderDate:ov.seenProviderDate});
  const snap=S.get('snap_'+ticker);
  if(snap)S.set('snap_'+ticker,{...snap,earningsProviderChange:null});
  return true;
}
// Last confirmed/verified report date on or before today, from the same trust
// filters the rest of the earnings pipeline uses.
function _lastEarningsReportDate(ticker){
  const today=_todayET();
  let best=null;
  const consider=d=>{if(typeof d==='string'&&d<=today&&(!best||d>best))best=d;};
  try{
    (S.get('earnings_confirmed_'+ticker)||[]).forEach(c=>consider(c&&c.date));
    (S.get('earnings_hist_'+ticker)?.data||[]).forEach(e=>{
      if(e&&_earningsHistoryIsUsable(ticker,e))consider(e.override?.date||e.date);
    });
  }catch{}
  return best;
}
// Flag-only sanity hint: an upcoming date unusually far after the last report
// often means the provider skipped a quarter. Never changes any date.
function _earningsGapHint(ticker,upcomingDate){
  if(!upcomingDate)return null;
  const last=_lastEarningsReportDate(ticker);
  if(!last||last>=upcomingDate)return null;
  const days=Math.round((Date.parse(upcomingDate+'T12:00:00Z')-Date.parse(last+'T12:00:00Z'))/86400000);
  if(days<=_EARN_GAP_HINT_DAYS)return null;
  return{days,lastDate:last,text:days+' days after the last report (usually about 90)'};
}

// Parse an addedTs string (format: "MM/DD/YYYY, HH:MM PT/UTC/local") into a
// Date for comparison. Returns null if unparseable.
function _parseAddedTs(ts){
  if(!ts)return null;
  const m=String(ts).match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  if(!m)return null;
  return new Date(Date.UTC(+m[3],+m[1]-1,+m[2]));
}

// One-time-in-spirit (but flagless) cleanup: a bug live from v251 through v256
// fed Yahoo's fiscal PERIOD-END dates into earnings_confirmed_ instead of
// announcement dates. Rather than guessing from what a date's value looks like
// (a real earnings date could, rarely, land near a quarter boundary -- that's
// not a safe signal to delete on), this filters by *when* each entry was
// written: only entries added during the actual window the buggy code was
// live (2026-07-14 through 2026-07-18, generously covering the session this
// shipped in) are removed. Everything older -- including months or years of
// genuine confirmed dates -- is structurally untouched, since its addedTs
// can never fall in that window. Safe to call on every init: it's anchored
// to a fixed historical range, so it naturally stops matching anything once
// enough real time has passed, with no flag or export bookkeeping needed.
// Can be deleted outright in a few months once this window is long past.
function purgeContaminatedConfirmedEarnings(){
  try{
    const winStart=new Date(Date.UTC(2026,6,14)),winEnd=new Date(Date.UTC(2026,6,18));
    Object.keys(localStorage).filter(k=>k.startsWith('earnings_confirmed_')).forEach(k=>{
      const arr=S.get(k)||[];
      const clean=arr.filter(e=>{
        const added=_parseAddedTs(e.addedTs);
        return !(added&&added>=winStart&&added<=winEnd);
      });
      if(clean.length!==arr.length)S.set(k,clean);
    });
  }catch{}
}

function computeHVRSeries(ticker,preloadedHist2y){
  try{
    const h2=preloadedHist2y||S.get('hist2y_'+ticker);
    if(!h2?.closes?.length||h2.closes.length<63)return null;
    const closes=h2.closes;
    const timestamps=h2.timestamps;

    // Daily log returns (aligned to closes)
    const logRet=[];
    const logRetIdx=[]; // which close index each return corresponds to
    for(let i=1;i<closes.length;i++){
      if(closes[i]!=null&&closes[i]>0&&closes[i-1]!=null&&closes[i-1]>0){
        logRet.push(Math.log(closes[i]/closes[i-1]));
        logRetIdx.push(i);
      }
    }
    if(logRet.length<42)return null;

    // Rolling 21-day annualized HRV
    const win=21;const annFactor=Math.sqrt(252);
    const hrvs=[];
    const hrvTsIdx=[];
    for(let i=win;i<=logRet.length;i++){
      const slice=logRet.slice(i-win,i);
      const m=slice.reduce((s,v)=>s+v,0)/win;
      const variance=slice.reduce((s,v)=>s+(v-m)*(v-m),0)/(win-1);
      hrvs.push(Math.sqrt(variance)*annFactor);
      hrvTsIdx.push(logRetIdx[i-1]); // timestamp index in closes array
    }

    // Compute rolling 1-year min/max for normalization (252 windows)
    const hvrSeries=[];
    const hvrTimestamps=[];
    for(let i=0;i<hrvs.length;i++){
      const window=hrvs.slice(Math.max(0,i-251),i+1);
      const minH=Math.min(...window);
      const maxH=Math.max(...window);
      const normalized=maxH>minH?Math.min(100,Math.max(0,Math.round((hrvs[i]-minH)/(maxH-minH)*100))):50;
      hvrSeries.push(normalized);
      hvrTimestamps.push(timestamps[hrvTsIdx[i]]);
    }
    return{values:hvrSeries,timestamps:hvrTimestamps};
  }catch{return null;}
}

function ivrInfo(val){
  // Unified HVR scale used throughout the app:
  // <30 Low | 30-49 Normal | 50-69 Elevated | >=70 High
  if(val===null)return{badge:'',guidance:'HVR not available -- fetch options data to compute.'};
  if(val<30)return{badge:`<span class="ivr-badge ivr-low">Low HVR (${val.toFixed(0)})</span>`,guidance:`HVR ${val.toFixed(0)}: Stock moving less than usual. Premiums relatively thin.`};
  if(val<50)return{badge:`<span class="ivr-badge ivr-normal">Normal HVR (${val.toFixed(0)})</span>`,guidance:`HVR ${val.toFixed(0)}: Realized volatility in normal range. Standard conditions for premium collection.`};
  if(val<70)return{badge:`<span class="ivr-badge ivr-elevated">Elevated HVR (${val.toFixed(0)})</span>`,guidance:`HVR ${val.toFixed(0)}: Stock moving more than usual. Above-average premium opportunity.`};
  return{badge:`<span class="ivr-badge ivr-high">High HVR (${val.toFixed(0)})</span>`,guidance:`HVR ${val.toFixed(0)}: Stock at high end of its volatility range. Exceptional premiums -- tread carefully on naked puts.`};
}

const POS_WORDS=['beat','beats','surge','surges','upgrade','upgrades','raises','record','strong','soar','gain','rally','top'];
const NEG_WORDS=['miss','misses','cut','cuts','downgrade','downgrades','warning','weak','fall','drop','investigation','recall','decline','loss'];

function newsSentiment(h){const l=h.toLowerCase();if(POS_WORDS.some(w=>l.includes(w)))return{dot:'pos',css:'color:var(--green)'};if(NEG_WORDS.some(w=>l.includes(w)))return{dot:'neg',css:'color:var(--red)'};return{dot:'neu',css:'color:var(--text3)'};}

function sentDot(s){return s.dot==='pos'?'&#x1F7E2;':s.dot==='neg'?'&#x1F534;':'&#x26AA;';}

function renderNewsItems(newsArr,maxItems=5){if(!newsArr||!newsArr.length)return'<div style="font-family:var(--mono);font-size:11px;color:var(--text3);padding:8px 0">No recent news available</div>';const items=newsArr.slice(0,maxItems);const pos=items.filter(n=>newsSentiment(n.headline).dot==='pos').length;const neg=items.filter(n=>newsSentiment(n.headline).dot==='neg').length;return`<div style="font-family:var(--mono);font-size:10px;color:var(--text3);margin-bottom:8px">${items.length} articles -- ${pos} positive, ${neg} negative</div>`+items.map(n=>{const s=newsSentiment(n.headline);const _href=_safeHref(n.url);const _headline=_escHtml(n.headline);return`<div class="news-item"><div class="news-headline"><span style="${s.css}">${sentDot(s)}</span> ${_href?`<a href="${_href}" target="_blank" rel="noopener">${_headline}</a>`:_headline}</div><div class="news-meta">${_escHtml(n.source)} -- ${relTime(n.datetime)}</div>${n.summary?`<div class="news-summary">${_escHtml(n.summary.slice(0,120))}...</div>`:''}</div>`;}).join('');}

// ── Debug log (rolling 20 entries, displayed in Settings) ─────────────────────
window._dbgLog = [];
function dbgLog(msg){
  const ts = new Date().toLocaleTimeString('en-US',{hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false});
  window._dbgLog.unshift('['+ts+'] '+msg);
  if(window._dbgLog.length > 20) window._dbgLog.pop();
}
function clearDbgLog(){ window._dbgLog = []; refreshDbgLogDisplay(); }
function refreshDbgLogDisplay(){
  const el = document.getElementById('debug-log-entries');
  if(!el) return;
  el.innerHTML = window._dbgLog.length
    ? window._dbgLog.map(l=>'<div style="border-bottom:1px solid var(--border);padding:3px 0;word-break:break-all">'+l+'</div>').join('')
    : '<div style="color:var(--text3)">No entries yet.</div>';
}

// ── Black-Scholes core (Wheel Backtest) ─────────────────────────────────────
// Standard European option pricing, used to approximate historical premiums
// where real historical implied-vol data isn't available (see
// _realizedVolAsOf below for the vol input this uses instead). Standard
// Abramowitz & Stegun approximation for the normal CDF -- accurate to
// ~7.5e-8, the conventional choice for finance code that doesn't have
// access to a real erf() implementation.
function _normCDF(x){
  const a1=0.319381530,a2=-0.356563782,a3=1.781477937,a4=-1.821255978,a5=1.330274429;
  const absX=Math.abs(x);
  const k=1/(1+0.2316419*absX);
  const phi=Math.exp(-absX*absX/2)/Math.sqrt(2*Math.PI);
  const poly=k*(a1+k*(a2+k*(a3+k*(a4+k*a5))));
  const cdf=1-phi*poly;
  return x>=0?cdf:1-cdf;
}

function _bsD1D2(S,K,T,r,sigma,q){
  q=q||0;
  const d1=(Math.log(S/K)+(r-q+sigma*sigma/2)*T)/(sigma*Math.sqrt(T));
  const d2=d1-sigma*Math.sqrt(T);
  return{d1,d2};
}

function _bsCallPrice(S,K,T,r,sigma,q){
  if(T<=0||sigma<=0)return Math.max(S-K,0);
  q=q||0;
  const{d1,d2}=_bsD1D2(S,K,T,r,sigma,q);
  return S*Math.exp(-q*T)*_normCDF(d1)-K*Math.exp(-r*T)*_normCDF(d2);
}

function _bsPutPrice(S,K,T,r,sigma,q){
  if(T<=0||sigma<=0)return Math.max(K-S,0);
  q=q||0;
  const{d1,d2}=_bsD1D2(S,K,T,r,sigma,q);
  return K*Math.exp(-r*T)*_normCDF(-d2)-S*Math.exp(-q*T)*_normCDF(-d1);
}

// Solves for the strike matching a target delta magnitude (e.g. 0.30 for a
// 30-delta put/call), via bisection. Delta is monotonic in K for both put
// and call (confirmed: put delta decreases from 0 toward -1 as K rises;
// call delta decreases from 1 toward 0 as K rises), so bisection over a
// wide bracket is guaranteed to converge -- simpler and more robust here
// than Newton-Raphson, and precision to a fraction of a cent in strike
// terms is already far beyond what this approximation's other simplifying
// assumptions (realized vol as an IV proxy, no skew) would justify anyway.
// Finds the MOST-OTM strike that still clears a minimum annualized yield
// floor -- a different targeting philosophy than delta-based selection.
// Yield is a monotonically DECREASING function of how far OTM the strike
// sits (moving away from the money always lowers premium, so always
// lowers yield too), which means ATM (K=S) is the maximum yield
// achievable while staying OTM-eligible -- if ATM itself can't clear the
// floor, nothing further OTM can either (returns null, signaling
// infeasibility at this DTE/vol combination). Otherwise bisects between
// ATM and a deep-OTM bound to find the boundary strike where yield
// exactly equals the floor -- the most conservative strike still
// consistent with hitting the target.
function _annualizedYieldPct(premium,S,T){
  return(premium/S)*(365/(T*365))*100;
}

function _solveStrikeForYieldFloor(S,T,r,sigma,targetFloorPct,optionType,q){
  const bsPriceFn=optionType==='put'?_bsPutPrice:_bsCallPrice;
  const atmPremium=bsPriceFn(S,S,T,r,sigma,q);
  const atmYield=_annualizedYieldPct(atmPremium,S,T); // strike==spot at the money, so this line is convention-agnostic either way
  if(atmYield<targetFloorPct)return null; // not reachable at this DTE, even at the money

  let lo,hi;
  if(optionType==='put'){lo=S*0.3;hi=S;}else{lo=S;hi=S*2.0;}
  for(let i=0;i<60;i++){
    const mid=(lo+hi)/2;
    // Puts: yield on actual committed capital is premium/strike (the cash
    // reserved to secure the put), matching how a real CSP position's
    // notional is valued elsewhere in this app -- not premium/spot, which
    // is unrelated to what's actually tied up for this specific trade.
    // Calls keep spot as the denominator (premium relative to the value of
    // shares already held), which is the standard covered-call convention.
    const yieldDenom=optionType==='put'?mid:S;
    const yieldPct=_annualizedYieldPct(bsPriceFn(S,mid,T,r,sigma,q),yieldDenom,T);
    if(optionType==='put'){
      if(yieldPct>=targetFloorPct)hi=mid;else lo=mid; // converge toward the smallest feasible (most OTM) K
    }else{
      if(yieldPct>=targetFloorPct)lo=mid;else hi=mid; // converge toward the largest feasible (most OTM) K
    }
  }
  return optionType==='put'?hi:lo;
}

// Rolling annualized realized volatility as of a specific historical index
// only -- never looks past `idx`, which is what keeps the backtest honest
// (a real trader on that date couldn't have known anything past it either).
// Same log-return/stdev/sqrt(252) annualization already used and tested in
// computeHVRSeries, just returning the raw value instead of a 0-100 rank,
// and computed at an arbitrary point rather than as a full series.
function _realizedVolAsOf(closes,idx,window){
  window=window||21;
  if(idx<window)return null;
  const logRet=[];
  for(let i=idx-window+1;i<=idx;i++){
    if(closes[i]!=null&&closes[i]>0&&closes[i-1]!=null&&closes[i-1]>0){
      logRet.push(Math.log(closes[i]/closes[i-1]));
    }
  }
  if(logRet.length<window*0.8)return null;
  const m=logRet.reduce((s,v)=>s+v,0)/logRet.length;
  const variance=logRet.reduce((s,v)=>s+(v-m)*(v-m),0)/(logRet.length-1);
  return Math.sqrt(variance)*Math.sqrt(252);
}
